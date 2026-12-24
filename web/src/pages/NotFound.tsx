import { Link } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { Wordmark } from '../components/Wordmark'
import { LostTv } from '../components/Doodles'
import { useT } from '../i18n'

export function NotFound() {
  const t = useT()
  return (
    <main className="flex min-h-dvh flex-col bg-surface px-5 py-5 text-ink sm:px-8">
      <Link to="/" className="w-fit text-lead" aria-label={t('Partello home')}>
        <Wordmark />
      </Link>
      <div className="flex flex-1 flex-col items-center justify-center py-16 text-center">
        <LostTv className="w-60 sm:w-72" />
        <h1 className="display mt-8 text-heading sm:text-[2.75rem]">{t('This page left the room')}</h1>
        <p className="mt-3 max-w-md text-lead text-muted">{t("The address doesn't match anything on Partello.")}</p>
        <Link to="/" className="mt-8 inline-flex h-12 items-center gap-2 rounded-full bg-brand px-6 font-semibold text-white shadow-soft hover:bg-brand-deep">
          <ArrowLeft className="size-4" aria-hidden="true" /> {t('Back to Partello')}
        </Link>
      </div>
    </main>
  )
}
