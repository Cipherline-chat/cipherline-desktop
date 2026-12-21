//! macOS-native pieces of the host (cfg(target_os = "macos") only).
//!
//! Notifications go through UNUserNotificationCenter, which is what Electron's
//! macOS `Notification` uses. The behaviour matches electron/notifications.ts:
//! - silent, because the renderer plays its own sound;
//! - title clipped to 64 chars and body to 200, like the Windows toast;
//! - an inline Reply field when the renderer asks for one;
//! - the same id replaces the earlier notification (one per conversation);
//! - no avatar: Electron's `icon` is ignored on macOS too, so the app icon shows.
//!
//! The conversation id rides in the notification's `threadIdentifier`, which also
//! groups the conversation in Notification Center. It is read back on click or reply.

use crate::winnative::ToastEvent;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread};
use objc2_foundation::{NSArray, NSError, NSObject, NSObjectProtocol, NSSet, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction, UNNotificationActionOptions,
    UNNotificationCategory, UNNotificationCategoryOptions, UNNotificationPresentationOptions, UNNotificationRequest,
    UNNotificationResponse, UNTextInputNotificationAction, UNTextInputNotificationResponse, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};
use std::sync::{Mutex, Once};

/// The category that carries the Reply text field.
const REPLY_CATEGORY: &str = "cl-reply";
const REPLY_ACTION: &str = "reply";

type Handler = Box<dyn Fn(ToastEvent) + Send + Sync>;
static HANDLER: Mutex<Option<Handler>> = Mutex::new(None);
/// The placeholder the registered reply category was built with.
static REPLY_PLACEHOLDER: Mutex<Option<String>> = Mutex::new(None);
static INIT: Once = Once::new();

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "ClNextNotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        // Shown even while the app is in front: the renderer decides when to notify.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            handler.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            handler: &block2::DynBlock<dyn Fn()>,
        ) {
            on_response(response);
            handler.call(());
        }
    }
);

impl Delegate {
    fn new() -> Retained<Self> {
        let this = Self::alloc().set_ivars(());
        unsafe { msg_send![super(this), init] }
    }
}

fn on_response(response: &UNNotificationResponse) {
    let conv_id = response.notification().request().content().threadIdentifier().to_string();
    if !valid_conv_id(&conv_id) {
        return;
    }
    let action = response.actionIdentifier().to_string();
    let typed = if action == REPLY_ACTION {
        response.downcast_ref::<UNTextInputNotificationResponse>().map(|t| t.userText().to_string())
    } else {
        None
    };
    let ev = match typed {
        Some(text) if !text.trim().is_empty() => ToastEvent::Replied { conv_id, text: text.chars().take(4000).collect() },
        _ => ToastEvent::Clicked { conv_id },
    };
    if let Some(h) = HANDLER.lock().unwrap().as_ref() {
        h(ev);
    }
}

/// The same rule main.rs applies before showing (`notifShow`): a non-empty, short id with no markup.
fn valid_conv_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && !id.contains(['<', '>', '"', '&'])
}

fn center() -> Retained<UNUserNotificationCenter> {
    let c = UNUserNotificationCenter::currentNotificationCenter();
    INIT.call_once(|| {
        // The center holds its delegate weakly: this one lives for the whole process.
        let d = Delegate::new();
        c.setDelegate(Some(ProtocolObject::from_ref(&*d)));
        std::mem::forget(d);
    });
    c
}

/// Registers the delegate early, so a click that launched or woke the app is delivered.
pub fn init() {
    let _ = center();
}

fn ensure_reply_category(c: &UNUserNotificationCenter, placeholder: &str) {
    let mut cur = REPLY_PLACEHOLDER.lock().unwrap();
    if cur.as_deref() == Some(placeholder) {
        return;
    }
    let action = UNTextInputNotificationAction::actionWithIdentifier_title_options_textInputButtonTitle_textInputPlaceholder(
        &NSString::from_str(REPLY_ACTION),
        &NSString::from_str("Reply"),
        UNNotificationActionOptions::empty(),
        &NSString::from_str("Send"),
        &NSString::from_str(placeholder),
    );
    let action: Retained<UNNotificationAction> = Retained::into_super(action);
    let category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
        &NSString::from_str(REPLY_CATEGORY),
        &NSArray::from_retained_slice(&[action]),
        &NSArray::new(),
        UNNotificationCategoryOptions::empty(),
    );
    c.setNotificationCategories(&NSSet::from_retained_slice(&[category]));
    *cur = Some(placeholder.to_owned());
}

/// Shows (or replaces, by `id`) one notification. `on_event` receives the click or reply.
pub fn show_notification(
    id: &str,
    title: &str,
    body: &str,
    conv_id: &str,
    reply_placeholder: Option<&str>,
    on_event: impl Fn(ToastEvent) + Send + Sync + 'static,
) -> Result<(), String> {
    if !valid_conv_id(conv_id) {
        return Err("invalid conversation id".into());
    }
    *HANDLER.lock().unwrap() = Some(Box::new(on_event));
    let clip = |s: &str, n: usize| -> String { s.chars().take(n).collect() };
    let c = center();
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&clip(title, 64)));
    content.setBody(&NSString::from_str(&clip(body, 200)));
    content.setThreadIdentifier(&NSString::from_str(conv_id));
    // No sound: the renderer plays its own (Electron passes `silent: true`).
    content.setSound(None);
    if let Some(ph) = reply_placeholder {
        ensure_reply_category(&c, &clip(ph, 64));
        content.setCategoryIdentifier(&NSString::from_str(REPLY_CATEGORY));
    }
    let tag = if id.is_empty() { conv_id.to_owned() } else { clip(id, 128) };
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&tag), &content, None);
    // Asking again after the person has answered returns at once with that answer (no prompt).
    let c2 = c.clone();
    let done = RcBlock::new(move |granted: Bool, _err: *mut NSError| {
        if !granted.as_bool() {
            crate::hlog!("notif: not allowed");
            return;
        }
        let added = RcBlock::new(|err: *mut NSError| {
            if !err.is_null() {
                crate::hlog!("notif: add failed");
            }
        });
        c2.addNotificationRequest_withCompletionHandler(&request, Some(&added));
    });
    c.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Badge,
        &done,
    );
    Ok(())
}

/// Removes every notification this app has delivered (notifCloseAll).
pub fn clear_notifications() {
    let c = center();
    c.removeAllDeliveredNotifications();
    c.removeAllPendingNotificationRequests();
}

#[cfg(test)]
mod tests {
    use super::valid_conv_id;

    #[test]
    fn conv_id_rule_matches_main() {
        assert!(valid_conv_id("c1"));
        assert!(!valid_conv_id(""));
        assert!(!valid_conv_id(&"x".repeat(129)));
        assert!(!valid_conv_id("a<b"));
        assert!(!valid_conv_id("a&b"));
    }
}
