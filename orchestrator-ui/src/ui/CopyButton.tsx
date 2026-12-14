import { AppButton } from './AppButton';

/** A quiet Copy button: a click puts `text` on the clipboard. */
export function CopyButton({ text }: { text: string }) {
  return (
    <AppButton variant="quiet" onClick={() => navigator.clipboard.writeText(text)}>
      Copy
    </AppButton>
  );
}
