/* A pretend native app with a made-up server, for driving the built page in a browser. Never part of the phone build.
   harness.html?s=list|none|full|long|voice&theme=dark|light&locale=en&manual=1 */
(function () {
    'use strict';
    var q = new URLSearchParams(location.search);
    var scenario = q.get('s') || 'list';
    var id = function (n) { return '00000000-0000-4000-8000-' + String(n).padStart(12, '0'); };
    var SID = id(1), ME = id(2), INSTALL = id(3);
    var R = { everyone: id(10), member: id(11), watcher: id(12), keeper: id(13), arrival: id(14) };
    var C = { welcome: id(20), chat: id(21), mods: id(22), deck: id(23) };
    var long = scenario === 'long';
    var roles = [
        { role_id: R.keeper, name: long ? 'Lighthouse keepers of the far northern breakwater and pier' : 'Lamp Keeper', position: 4, permissions: '0', is_everyone: false },
        { role_id: R.watcher, name: 'Tide Watcher', position: 3, permissions: '0', is_everyone: false },
        { role_id: R.member, name: 'Member', position: 2, permissions: '0', is_everyone: false },
        { role_id: R.arrival, name: 'New Arrival', position: 1, permissions: '0', is_everyone: false },
        { role_id: R.everyone, name: '@everyone', position: 0, permissions: '0', is_everyone: true },
    ];
    var channels = [
        { channel_id: C.welcome, name: 'welcome', kind: 'text', position: 0 },
        { channel_id: C.chat, name: long ? 'harbor-chat-for-everything-that-does-not-fit-anywhere-else' : 'harbor-chat', kind: 'text', position: 1 },
        { channel_id: C.mods, name: 'keepers-only', kind: 'text', position: 2 },
        { channel_id: C.deck, name: 'Upper deck', kind: 'huddle', position: 3 },
    ];
    var members = [
        { user_id: ME, username: 'odessa', nickname: 'Odessa Quill' },
        { user_id: id(31), username: 'pip', nickname: 'Pip Marlow' },
        { user_id: id(32), username: long ? 'bartholomew_of_the_very_long_harbor_name_indeed' : 'bram', nickname: null },
    ];
    var name = long ? 'Sign-up desk for new crew members' : 'Sign-up Desk';
    var approved = { kind: 'app_submission_approved', install_id: INSTALL, box: 'join' };
    var row = function (n, over, doc) {
        return Object.assign({ id: id(100 + n), name: doc.name, category: doc.category, trigger_kind: (doc.trigger || doc.triggers[0]).kind, enabled: true, mode: doc.mode, paused_reason: null, paused_at: null, version: 3, runs_on: 'server', updated_at: '2026-01-05T10:00:00.000Z', automation: doc }, over);
    };
    var simple = { schema: 'cipherline.automation/v1', name: 'Welcome new crew', category: 'welcome', enabled: true, mode: 'on', trigger: approved, conditions: [], actions: [{ type: 'add_role', role_id: R.member }] };
    var second = { schema: 'cipherline.automation/v1', name: 'Tell the keepers', category: 'notify', enabled: true, mode: 'test', trigger: approved, conditions: [{ type: 'account_age_min_days', days: 7 }], actions: [{ type: 'alert_mods' }] };
    var full = {
        schema: 'cipherline.automation/v2', name: long ? 'Everything that happens when somebody new comes aboard the ship' : 'Everything for new crew', category: 'welcome', enabled: true, mode: 'test',
        triggers: [approved, { kind: 'member_joined' }, { kind: 'role_added', role_id: R.arrival }, { kind: 'warn_count_reached', count: 3 }, { kind: 'schedule', cron: '30 9 * * 1', tz: 'America/Chicago' }],
        when: { all: [
            { type: 'day_of_week', days: [1, 2, 3, 4, 5], tz: 'America/Chicago' },
            { type: 'time_between', from: '22:00', to: '06:00', tz: 'Europe/London' },
        ] },
        // Checks and actions on a member sit in an If: the schedule trigger is about nobody.
        steps: [
            { type: 'if', if: { all: [
                { type: 'trigger_is', kinds: ['app_submission_approved', 'member_joined', 'role_added', 'warn_count_reached'] },
                { any: [{ type: 'has_role', role_id: R.arrival }, { type: 'account_age_min_days', days: 30 }] },
                { not: { type: 'has_role', role_id: R.keeper } },
            ] }, then: [
                { type: 'add_role', role_id: R.watcher },
                { type: 'send_notice', kind: 'welcome', channel_id: C.welcome },
                { type: 'timeout', seconds: 3600, reason: 'Cooling off' },
            ], else: [{ type: 'slowmode', channel_id: C.chat, seconds: 30 }] },
            { type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['app_submission_approved'] }] }, then: [
                { type: 'send_email', to: 'team', body: 'Somebody new was approved. Please say hello this week.', members: [ME], addresses: [id(41)] },
            ] },
            { type: 'post_scheduled_message', scheduled_message_id: id(51) },
        ],
    };
    var voice = { schema: 'cipherline.automation/v2', name: 'Deck watch', category: 'activity', enabled: true, mode: 'test', triggers: [approved, { kind: 'voice_joined' }], when: { all: [{ type: 'channel_is', channel_ids: [C.deck] }] }, steps: [{ type: 'alert_mods' }] };
    // The other six trigger types (one automation holds at most five), so the editor shows each one's own fields.
    var more = function (n, triggers) { return { schema: 'cipherline.automation/v2', name: n, category: 'notify', enabled: true, mode: 'test', triggers: [approved].concat(triggers), steps: [{ type: 'alert_mods' }] }; };
    var others = [
        row(5, {}, more('Arrivals and leavers', [{ kind: 'member_verified', include_returning: true }, { kind: 'rules_accepted' }, { kind: 'role_removed', role_id: R.watcher }, { kind: 'voice_joined', channel_id: C.deck }])),
        row(6, {}, Object.assign(more('Calls, reports and activity', [{ kind: 'call_started' }, { kind: 'report_filed' }, { kind: 'activity_threshold', metric: 'voice_hours', at: 10 }]), { category: 'activity' })),
    ];
    var rows = scenario === 'voice' ? [row(4, {}, voice)] : scenario === 'none' ? [] : scenario === 'full' || scenario === 'long' ? [row(3, {}, full)].concat(others, [row(1, {}, simple)]) : [row(1, {}, simple), row(2, {}, second)];
    var addresses = [
        { address_id: id(41), email: long ? 'harbor.watch.night.shift.coordinator@lantern-harbor-volunteers.example' : 'watch@lantern.example', confirmed: true },
        { address_id: id(42), email: 'dock@lantern.example', confirmed: false },
    ];
    var made = 0;
    var state = window.__fake = { sent: [], refused: [], csp: [], delay: Number(q.get('delay') || 5), silent: false, fail: null };
    document.addEventListener('securitypolicyviolation', function (e) { state.csp.push(e.violatedDirective + ' ' + e.blockedURI); });

    function answer(req) {
        var p = req.path, base = '/servers/' + SID, m = req.method;
        if (state.fail && p.indexOf(state.fail.path) >= 0) return [state.fail.status, state.fail.data || {}];
        if (p === base + '/automations' && m === 'GET') return [200, { pending_migration: false, automations: rows, can_edit: true }];
        if (p === base + '/automations' && m === 'POST') { rows = rows.concat(row(9, {}, req.body.automation || req.body)); return [201, {}]; }
        if (p === base + '/automations/simulate') {
            if (req.body.try) {
                return [200, { plan: { trigger_kind: req.body.try.trigger_kind, gate: true, branches: [{ path: 'steps[0]', took: 'then' }, { path: 'steps[1]', took: 'then' }], actions: [{ index: 0, path: 'steps[0].then[0]', type: 'add_role' }, { index: 1, path: 'steps[0].then[1]', type: 'send_notice' }, { index: 2, path: 'steps[1].then[0]', type: 'send_email' }] } }];
            }
            return [200, { dry_run: true, trigger: 'app_submission_approved', would_affect: 3, would_match: 3, joins_last_7_days: 5, note: 'Based on the last 7 days.' }];
        }
        if (p.indexOf(base + '/automations/') === 0) {
            var rid = p.slice((base + '/automations/').length);
            if (m === 'DELETE') { rows = rows.filter(function (r) { return r.id !== rid; }); return [204, null]; }
            rows = rows.map(function (r) { return r.id === rid ? Object.assign({}, r, { automation: req.body.automation, name: req.body.automation.name, version: r.version + 1 }) : r; });
            return [200, {}];
        }
        if (p === base + '/roles' && m === 'GET') return [200, roles];
        if (p === base + '/roles' && m === 'POST') { var nr = { role_id: id(200 + (++made)), name: req.body.name, position: 1, permissions: '0', is_everyone: false }; roles = roles.concat(nr); return [201, nr]; }
        if (p === base + '/channels') return [200, channels];
        if (p === base + '/categories') return [200, []];
        if (p === '/miniapps' + base + '/installs') return [200, { installs: [{ install_id: INSTALL, channel_id: C.welcome }] }];
        if (p === base + '/scheduled-messages') return [200, { pending_migration: false, messages: [{ id: id(51), channel_id: C.welcome, series_id: null, release_at: '2030-05-06T14:00:00.000Z', status: 'pending' }], series: [] }];
        if (p === base + '/members') return [200, members];
        if (p === base + '/app-emails' && m === 'GET') return [200, { addresses: addresses }];
        if (p === base + '/app-emails' && m === 'POST') { addresses = addresses.concat({ address_id: id(300 + (++made)), email: req.body.email, confirmed: false }); return [201, {}]; }
        if (p.indexOf(base + '/app-emails/') === 0) return [204, null];
        if (p === '/native/templates') return [200, { ok: true, id: 'wording-' + (++made) }];
        if (p.indexOf('/native/templates/') === 0) return [200, { kind: 'ok', text: 'Welcome aboard, {user}!' }];
        state.refused.push(req);
        return [404, {}];
    }

    window.ClNative = {
        send: function (json) {
            var msg = JSON.parse(json);
            state.sent.push(msg);
            if (msg.type === 'ready' && !q.get('manual')) setTimeout(state.start, 0);
            if (msg.method && !state.silent) {
                var a = answer(msg);
                setTimeout(function () { window.clReply(JSON.stringify({ id: msg.id, status: a[0], data: a[1] })); }, state.delay);
            }
        },
    };
    state.payload = {
        serverId: SID, userId: ME, app: { installId: INSTALL, name: name, ref: { on: 'approved', box: 'join' } },
        locale: q.get('locale') || 'en', theme: q.get('theme') === 'light' ? 'light' : 'dark', tokens: {}, mayCreateRoles: q.get('roles') !== 'no',
        insets: { top: Number(q.get('top') || 0), right: 0, bottom: Number(q.get('bottom') || 0), left: 0 },
    };
    state.start = function () { return window.clStart(state.payload); };
})();
