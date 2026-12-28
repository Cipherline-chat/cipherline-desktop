import React from 'react';
import './cl-check.css';

/**
 * The kit checkbox for places that need a real `<input type="checkbox">` (a `<label>` with links beside it, forms,
 * tests): the input is there and focusable but invisible, and the kit's box is drawn under it. Same look as
 * ClCheckbox. Every other prop goes to the input.
 */
export const ClCheck: React.FC<Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>> = ({ checked, className, style, ...rest }) => (
    <span className={['cl-kit', 'cl-check-host', className ?? ''].filter(Boolean).join(' ')} style={style}>
        <span className={checked ? 'clc on' : 'clc'}>
            <span className="cwrap">
                <span className="csh" />
                <span className="cbox">
                    <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true"><path className="chk" d="M2.5 7.5 L5.5 10.5 L11.5 3.5" /></svg>
                </span>
                <input type="checkbox" className="cl-check-input" checked={checked} {...rest} />
            </span>
        </span>
    </span>
);
