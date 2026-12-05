import React from 'react';
import { Hash, Link as LinkIcon, MessageSquare, Scale, Settings2, ShieldAlert, Tag, Users, Zap } from 'lucide-react';
import { auditCategoryOf } from '@cipherline/shared';

const CATEGORY_ICON: Record<string, React.ReactNode> = {
    members: <Users size={12} />, messages: <MessageSquare size={12} />, channels: <Hash size={12} />, roles: <Tag size={12} />,
    safety: <ShieldAlert size={12} />, rules: <Zap size={12} />, invites: <LinkIcon size={12} />, server: <Settings2 size={12} />,
};
export const categoryIcon = (action: string) => CATEGORY_ICON[auditCategoryOf(action)] ?? <Scale size={12} />;

