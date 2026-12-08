import { useState } from 'react'
import { ImageOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'

export default function ProductThumbnail({ src, alt, compact = false }) {
  const { t } = useTranslation()
  const [failedSrc, setFailedSrc] = useState(null)
  const noImage = t('pos.noImage', { defaultValue: 'No image' })

  return (
    <span
      className={cn(
        'block overflow-hidden bg-muted',
        compact ? 'h-10 w-14 shrink-0 rounded-md' : 'aspect-[194/109] w-full rounded-[10px]',
      )}
    >
      {src && src !== failedSrc ? (
        <img
          src={src}
          alt={alt}
          onError={() => setFailedSrc(src)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span
          role="img"
          aria-label={noImage}
          className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground"
        >
          <ImageOff
            aria-hidden="true"
            className={compact ? 'size-4' : 'size-8 sm:size-9'}
            strokeWidth={1.5}
          />
          <span
            className={cn(
              'font-medium',
              compact ? 'text-[10px] leading-none' : 'text-[11px] sm:text-xs',
            )}
          >
            {noImage}
          </span>
        </span>
      )}
    </span>
  )
}
