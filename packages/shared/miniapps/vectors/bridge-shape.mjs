// What every host must accept and answer, field by field, taken from the schemas in bridge.ts. The phones keep a copy of bridge-shape.json
// and compare their own rules with it, so a field that is optional here cannot be required there. Made by `UPDATE_VECTORS=1 vitest run bridge-shape`.
const range = (a, b) => `(${a ?? 0}..${b ?? ''})`;

/** One schema as plain data: text, numbers and lists as short strings, objects with `?` after an optional field. */
export function shape(sc) {
    switch (sc.t) {
        case 'str': return sc.oneOf ? `one(${[...sc.oneOf].sort().join('|')})` : sc.re ? `match ${sc.re.source.replace(/\\\//g, '/')}` : `text${range(sc.min, sc.max)}`;
        case 'num': return `${sc.int ? 'int' : 'num'}(${sc.min ?? ''}..${sc.max === undefined || sc.max >= Number.MAX_SAFE_INTEGER ? '' : sc.max})`;
        case 'bool': case 'null': return sc.t;
        case 'lit': return `lit(${sc.v})`;
        case 'arr': return { [`list${range(sc.min, sc.max)}`]: shape(sc.of) };
        case 'obj': return Object.fromEntries(Object.keys(sc.f).sort().map((k) => [(sc.opt ?? []).includes(k) ? `${k}?` : k, shape(sc.f[k])]));
        case 'rec': return { [`map(..${sc.max ?? ''})${sc.keyRe ? ` ${sc.keyRe.source}` : ''}`]: shape(sc.of) };
        case 'json': return `json(..${sc.maxBytes}${sc.sv ? ', sv' : ''})`;
        case 'bytes': return `bytes(..${sc.max})`;
        case 'any': return { any: sc.of.map(shape).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) };
        default: throw new Error(`no shape for ${sc.t}`);
    }
}

export function bridgeShape(methods, events, settingTypes) {
    const sorted = (o, f) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, f(o[k])]));
    return {
        methods: sorted(methods, (m) => ({ needs: m.needs ?? null, params: shape(m.params), result: shape(m.result) })),
        events: sorted(events, shape),
        setting_types: [...settingTypes].sort(),
    };
}
