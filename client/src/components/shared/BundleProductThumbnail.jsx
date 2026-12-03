import { useState } from 'react'
import { ImageOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export default function BundleProductThumbnail({ src, alt }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)

  if (!src || failed) {
    return (
      <span
        role="img"
        aria-label={t('pos.noImage', { defaultValue: 'No image' })}
        title={t('pos.noImage', { defaultValue: 'No image' })}
        className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted/60 text-muted-foreground"
      >
        <ImageOff className="size-4" strokeWidth={1.5} />
      </span>
    )
  }

  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className="size-8 shrink-0 rounded-md border bg-muted/40 object-contain"
    />
  )
}
