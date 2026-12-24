import { Link } from 'react-router'
import { Wordmark } from '../components/Wordmark'
import { Hero } from './landing/Hero'
import { ClosingCall, Footer, Itinerary, Questions, Sheets, Showcase } from './landing/Sections'
import { useReveal } from './landing/useReveal'
import { GenreGrid } from './landing/GenreGrid'
import { useT } from '../i18n'
import { ThemeSwitch } from '../components/ThemeSwitch'
import { LanguageSwitch } from '../i18n/LanguageSwitch'
import { InstallButton } from '../components/InstallButton'

export function Landing() {
  const t = useT()
  useReveal()
  return (
    <>
      <a href="#main" className="fixed top-2 left-2 z-50 -translate-y-24 rounded-full bg-paper px-4 py-2 font-semibold shadow-lift transition-transform focus:translate-y-0">
        {t('Skip to content')}
      </a>
      <header className="sticky top-0 z-40 border-b border-line/80 bg-paper/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1320px] items-center gap-6 px-5 sm:px-8">
          <Link to="/" className="text-lead" aria-label={t('Partello home')}>
            <Wordmark />
          </Link>
          <nav aria-label={t('Main')} className="ml-auto flex items-center gap-2 text-base font-semibold sm:gap-3">
            <a href="#genres" className="hidden rounded-full px-3 py-2 text-muted hover:bg-surface hover:text-ink lg:inline">
              {t('Pick a genre')}
            </a>
            <a href="#how" className="hidden rounded-full px-3 py-2 text-muted hover:bg-surface hover:text-ink md:inline">
              {t('How it works')}
            </a>
            <Link to="/developers" className="hidden rounded-full px-3 py-2 text-muted hover:bg-surface hover:text-ink md:inline">
              {t('Developers')}
            </Link>
            <InstallButton />
            <LanguageSwitch />
            <ThemeSwitch />
            <a href="#top" className="hidden h-10 items-center rounded-full bg-brand px-4 text-white hover:bg-brand-deep sm:inline-flex">
              {t('Create a room')}
            </a>
          </nav>
        </div>
      </header>
      <main id="main">
        <Hero />
        <GenreGrid />
        <Showcase />
        <Itinerary />
        <Sheets />
        <Questions />
        <ClosingCall />
      </main>
      <Footer />
    </>
  )
}
