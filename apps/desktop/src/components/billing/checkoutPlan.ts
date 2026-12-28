/** Which plan the open checkout sells, for the parts of it that name the plan. */
import { createContext } from 'react';
import type { PlanTier } from '@cipherline/shared';

export const CheckoutPlanContext = createContext<PlanTier>('pro');

/** Set when the buyer can go back and pick the other plan. */
export const CheckoutBackContext = createContext<(() => void) | null>(null);

/** The regular price the picked plan's founding price undercuts, when it does. */
export const CheckoutRegularContext = createContext<{ label: string; price: string } | null>(null);
