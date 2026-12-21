// After-fix only: leaf subscribers, as ChatPane / the DM list use them. Present only on builds that have liveEventStore.
import React from 'react';
import { useTypingUsers, useReadReceipts } from '../src/utils/liveEventStore';
let n = 0;
export const subCount = () => n;
// The conversation on screen (c0) plus one DM-list row (c1): only events for these may re-render anything.
const One: React.FC<{ id: string }> = ({ id }) => { n++; useTypingUsers(id); useReadReceipts(id); return null; };
export const Subs: React.FC = () => <><One id="c0" /><One id="c1" /></>;
