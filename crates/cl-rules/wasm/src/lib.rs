//! Plain C ABI over `cl_rules::api::call` for wasm32-unknown-unknown. No wasm-bindgen, no imports: instantiate with an
//! empty import object.
//!
//! Protocol: `p = clr_alloc(n)`; write `n` bytes of UTF-8 JSON at `p`; `len = clr_call(p, n)`; read `len` bytes at
//! `clr_result_ptr()`; `clr_dealloc(p, n)`. The result buffer is overwritten by the next call. Re-create typed-array
//! views after every call (memory may grow).

use std::cell::RefCell;

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn clr_alloc(len: u32) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1) as usize);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must come from `clr_alloc(len)` with the same `len`.
#[no_mangle]
pub unsafe extern "C" fn clr_dealloc(ptr: *mut u8, len: u32) {
    if !ptr.is_null() {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1) as usize));
    }
}

/// # Safety
/// `ptr..ptr+len` must be readable.
#[no_mangle]
pub unsafe extern "C" fn clr_call(ptr: *const u8, len: u32) -> u32 {
    let bytes = std::slice::from_raw_parts(ptr, len as usize);
    let out = match std::str::from_utf8(bytes) {
        Ok(s) => cl_rules::api::call(s),
        Err(_) => r#"{"ok":false,"error":{"code":"bad_request","message":"request is not UTF-8"}}"#.to_string(),
    };
    RESULT.with(|r| {
        *r.borrow_mut() = out.into_bytes();
        r.borrow().len() as u32
    })
}

#[no_mangle]
pub extern "C" fn clr_result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}
