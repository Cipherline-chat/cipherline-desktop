/**
 * The two plans side by side, each in its own box: Ultra first (cut gem), Pro second (crown).
 * Used by the desktop app and the website, so it takes every word as a prop.
 */
import React from 'react';
import { Check, Crown } from 'lucide-react';
import type { PlanTier } from '@cipherline/shared';
import { ClButton } from '../cl';
import { UltraGem } from '../cl/ultra/UltraGem';
import './plan-boxes.css';

export const PlanMark: React.FC<{ plan: PlanTier; size?: number }> = ({ plan, size = 52 }) => (
    <span className={`plan-mark plan-mark--${plan}`} style={{ width: size, height: size }} data-testid={`plan-mark-${plan}`} aria-hidden="true">
        {plan === 'plus' ? <UltraGem /> : <Crown size={Math.round(size * 0.55)} strokeWidth={2.25} />}
    </span>
);

export interface PlanPerk { title: string; detail?: string }

export interface PlanBox {
    plan: PlanTier;
    name: string;
    /** "$9.99/mo + tax" */
    price: string;
    /** "or $99.99/yr + tax", when the plan is also sold yearly. */
    yearly?: string;
    /** "Founding price" */
    tag?: string;
    /** The regular price a founding price undercuts, shown crossed out: "Regular price $9.99/mo". */
    regular?: { label: string; price: string };
    /** "Everything in Pro, and:" */
    intro?: string;
    perks: ReadonlyArray<PlanPerk>;
    cta: string;
    onPick: () => void;
    loading?: boolean;
}

export const PlanBoxes: React.FC<{ boxes: ReadonlyArray<PlanBox> }> = ({ boxes }) => (
    <div className="plan-boxes" data-testid="plan-boxes">
        {/* Ultra always leads, whatever order the caller built them in. */}
        {[...boxes].sort((a, b) => Number(b.plan === 'plus') - Number(a.plan === 'plus')).map((box) => (
            <section key={box.plan} className={`plan-box plan-box--${box.plan}`} data-testid={`plan-box-${box.plan}`} aria-label={box.name}>
                <header className="plan-box-head">
                    <PlanMark plan={box.plan} />
                    <div className="plan-box-title">
                        <h4>{box.name}</h4>
                        <div className="plan-box-price">{box.price}</div>
                        {box.regular && <div className="plan-box-regular" data-testid={`plan-regular-${box.plan}`}>{box.regular.label} <s>{box.regular.price}</s></div>}
                        {box.yearly && <div className="plan-box-yearly" data-testid={`plan-box-yearly-${box.plan}`}>{box.yearly}</div>}
                        {box.tag && <span className="plan-box-tag">{box.tag}</span>}
                    </div>
                </header>
                {box.intro && <div className="plan-box-intro">{box.intro}</div>}
                <ul className="plan-box-perks">
                    {box.perks.map((perk) => (
                        <li key={perk.title}>
                            <Check size={14} aria-hidden />
                            <span>
                                <span className="plan-box-perk">{perk.title}</span>
                                {perk.detail && <span className="plan-box-detail">{perk.detail}</span>}
                            </span>
                        </li>
                    ))}
                </ul>
                <ClButton type="button" variant={box.plan === 'plus' ? 'primary' : 'ghost'} fullWidth loading={box.loading} onClick={box.onPick}>
                    {box.cta}
                </ClButton>
            </section>
        ))}
    </div>
);
