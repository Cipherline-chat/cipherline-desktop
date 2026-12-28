/** What the sharer sees of the picture before it goes (contract §27), and the switch to leave it out. */
import { ClCheck } from '../../components/cl/ClCheck';
import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { CardShot } from './inviteSend';
import { PageStandIn } from './PageStandIn';
import { t } from '../../i18n';

/** `picture` is undefined while it is being taken and null when there is none. */
export const PagePreview: React.FC<{ site: string; picture: CardShot | null | undefined; included: boolean; onInclude: (on: boolean) => void }> = ({ site, picture, included, onInclude }) => {
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        if (!picture) return;
        const u = URL.createObjectURL(new Blob([picture.bytes as BlobPart], { type: 'image/jpeg' }));
        setUrl(u);
        return () => { URL.revokeObjectURL(u); setUrl(null); };
    }, [picture]);
    const taking = picture === undefined && included;
    return (
        <div className="mapp-invite-page">
            <div className="mapp-invite-shot">
                {included && picture && url ? <img src={url} alt={t('Picture of the page on {site}', { site })} />
                    : taking ? <div className="mapp-page-standin"><Loader2 size={20} className="app-spin" aria-hidden="true" /></div>
                        : <PageStandIn site={site} />}
            </div>
            <div className="mapp-invite-page-text">
                <div className="mapp-invite-page-site" title={site}>{site}</div>
                <div className="mapp-invite-page-say" role="status">
                    {!included ? t('No picture goes with it.')
                        : taking ? t('Taking a picture of the page…')
                            : picture ? t('This picture of the starting page goes with it.')
                                : t('No picture of this page, so the card gets this tile.')}
                </div>
                {picture !== null && (
                    <label className="mapp-invite-page-tick"><ClCheck checked={included} onChange={(e) => onInclude(e.target.checked)} /><span>{t('Include the picture')}</span></label>
                )}
            </div>
        </div>
    );
};
