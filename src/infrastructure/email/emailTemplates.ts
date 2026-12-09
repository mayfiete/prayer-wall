// The admin preview must render exactly what the edge functions send, so it
// uses the same templates. The canonical modules live with the edge functions
// (they cannot import from src/) and are dependency-free.
export {
  PREVIEWABLE_EMAILS,
  renderEmailPreview,
} from '../../../supabase/functions/_shared/email-preview'

export type { EmailPreviewKind } from '../../../supabase/functions/_shared/email-preview'
