import { useState } from 'react';
import { Composer } from './Composer';
import { DraftPreview, type DraftPreviewData } from './DraftPreview';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

export function CaptureView({
  api,
  onSaved,
  showToast
}: {
  api: LifeLogApi;
  onSaved: (dayKey: string) => void;
  showToast: (message: string, tone?: ToastTone) => void;
}) {
  const [preview, setPreview] = useState<DraftPreviewData | null>(null);

  return (
    <div className="capture-view">
      <Composer
        api={api}
        onSaved={onSaved}
        showToast={showToast}
        onDraftPreviewChange={setPreview}
      />
      <DraftPreview preview={preview} />
    </div>
  );
}
