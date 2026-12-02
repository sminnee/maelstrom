import { useState } from 'react';
import { useReadImage } from '../../api/files';
import { ApiError } from '../../api/http';
import { ImageLightbox } from '../../ui/ImageLightbox';
import styles from './cards.module.css';

/** The picture an image `Read` returned, or a line that says why there is none. */
export function ReadImage({
  image,
  path,
}: {
  image: { url: string | null; sha256: string | null };
  path: string;
}) {
  const file = useReadImage(image.url, image.sha256);
  const src = file.data?.src;
  const [broken, setBroken] = useState(false);
  const alt = path.split('/').pop() ?? path;
  if (!image.url) {
    return (
      <p className={styles.imageNote}>
        This image is outside the worktree or no longer on disk, so it cannot be shown.
      </p>
    );
  }
  if (file.error instanceof ApiError && file.error.code === 'unknown_id') {
    return <p className={styles.imageNote}>This image is no longer on disk.</p>;
  }
  if (file.error || broken) {
    return <p className={styles.imageNote}>This image could not be shown.</p>;
  }
  if (!src) return null;
  return (
    <div className={styles.readImage}>
      {file.data?.changed && <p className={styles.imageNote}>Changed since the agent read it.</p>}
      <ImageLightbox src={src} alt={alt} onError={() => setBroken(true)} />
    </div>
  );
}
