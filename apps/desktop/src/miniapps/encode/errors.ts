/** Why an upload could not be re-encoded. P5's upload path maps every code to MINIAPP_BAD_REQUEST (or TOO_LARGE). */
import { t } from '../../i18n';
export type EncodeErrorCode =
    | 'program'            // the bytes are a program, script, archive or document
    | 'not_accepted'       // a real audio/image file, but this app's shelf does not take that class
    | 'unknown_type'       // we cannot tell what it is (refused: allow-list)
    | 'input_too_big'      // the picked file is larger than we will decode
    | 'decode_failed'      // looked right but the engine could not decode it
    | 'empty'              // nothing audible / no pixels
    | 'too_long'           // decoded audio far longer than we will read (protects memory)
    | 'output_too_big'     // the fresh encode is still over the app's max_bytes
    | 'encoder_unavailable'; // this engine has no Opus/WebP encoder

const MESSAGES: Record<EncodeErrorCode, string> = {
    get program() { return t('That file is a program or archive, not a sound or picture.'); },
    get not_accepted() { return t('This app does not take that kind of file.'); },
    get unknown_type() { return t('That file type is not supported.'); },
    get input_too_big() { return t('That file is too big. Pick one under 8 MB.'); },
    get decode_failed() { return t('That file could not be read. Try saving it as MP3, WAV or OGG.'); },
    get empty() { return t('That file has nothing in it to play.'); },
    get too_long() { return t('That recording is too long. Cut it to under 10 minutes first.'); },
    get output_too_big() { return t('That file is still too big after shrinking it.'); },
    get encoder_unavailable() { return t('This version of Cipherline cannot convert files. Update the app and try again.'); },
};

export class EncodeError extends Error {
    readonly code: EncodeErrorCode;
    constructor(code: EncodeErrorCode, detail?: string) {
        super(detail ? `${MESSAGES[code]} (${detail})` : MESSAGES[code]);
        this.name = 'EncodeError';
        this.code = code;
    }
    /** The sentence to show the member. */
    get userMessage(): string { return MESSAGES[this.code]; }
}
