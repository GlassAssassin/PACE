import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { BookOpen, Brain, CalendarCheck, LineChart, Settings as SettingsIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useNavigationType } from 'react-router';
import type { ProfileDto } from '@pace/core';
import { api, getActiveProfileId, setActiveProfileId } from './api';
import { Settings } from './pages/Settings';
import { LessonPage } from './pages/Lesson';
import { QuickCheckPage } from './pages/Check';
import { ReviewPage } from './pages/Review';
import { NewSkill, SkillPage, SkillsList } from './pages/Skills';
import { ActivityPage } from './pages/Activity';
import { ExamPage } from './pages/Exam';
import { GraderCheckPage } from './pages/GraderCheck';
import { ProgressPage, TransferPage } from './pages/Progress';
import { HowYouLearn } from './pages/HowYouLearn';
import { Today } from './pages/Today';
import { UnitCheckPage } from './pages/UnitCheck';
import { ProfileForm, Welcome } from './pages/Welcome';
import { DevRender } from './render/DevRender';
import { DevWidgets } from './widgets/DevWidgets';
import { CodeChecks } from './code/CodeChecks';
import { useIsRemote } from './remote';
import { Button, Card, hueOf, Notice } from './ui';

const NAV = [
  { to: '/', label: 'Today', icon: CalendarCheck, end: true },
  { to: '/skills', label: 'Skills', icon: BookOpen, end: false },
  { to: '/progress', label: 'Progress', icon: LineChart, end: false },
  { to: '/learn', label: 'How you learn', icon: Brain, end: false },
  { to: '/settings', label: 'Settings', icon: SettingsIcon, end: false },
];

/** The app's mark, on a white tile so it reads on any background. */
export function Logo({ size = 34 }: { size?: number }) {
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-[26%] bg-white shadow-card" style={{ width: size, height: size }} aria-hidden>
      <img src="/logo.png" alt="" width={Math.round(size * 0.64)} height={Math.round(size * 0.64)} draggable={false} />
    </span>
  );
}

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

function ProfilePicker({ profiles, onPick, onCreated }: { profiles: ProfileDto[]; onPick: (p: ProfileDto) => void; onCreated: (p: ProfileDto) => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="page-glow min-h-full">
      <main className="mx-auto max-w-2xl space-y-8 px-5 py-14">
        <div className="flex items-center gap-3">
          <Logo size={44} />
          <span className="font-display text-2xl font-extrabold tracking-wide">PACE</span>
        </div>
        <h1 className="text-5xl font-bold leading-[1.05]">Who’s learning?</h1>
        <div className="grid gap-4 sm:grid-cols-2" data-testid="profile-picker">
          {profiles.map((p) => (
            <button
              key={p.id}
              onClick={() => onPick(p)}
              className="group flex items-center gap-4 rounded-3xl border border-line/70 bg-panel p-5 text-left text-xl font-semibold shadow-card transition-[transform,box-shadow] hover:-translate-y-0.5 hover:shadow-lift"
            >
              <span aria-hidden className={`${hueOf(p.id)} flex size-14 shrink-0 items-center justify-center rounded-2xl bg-hue-soft font-display text-2xl font-bold text-hue`}>
                {initial(p.displayName)}
              </span>
              {p.displayName}
            </button>
          ))}
        </div>
        {adding ? (
          <Card title="New profile">
            <ProfileForm onCreated={onCreated} />
          </Card>
        ) : (
          <Button onClick={() => setAdding(true)}>Add a profile</Button>
        )}
        <p className="text-sm text-muted">Profiles keep learning separate; they aren’t private from other people using this computer.</p>
      </main>
    </div>
  );
}

function Shell({ profile, profiles, onSwitch, onProfileDeleted }: { profile: ProfileDto; profiles: ProfileDto[]; onSwitch: () => void; onProfileDeleted: () => void }) {
  // A paired device (a phone, through the owner's remote address) has no code sandbox: code is run at the computer.
  const remote = useIsRemote();
  return (
    <div className="flex min-h-full flex-col md:flex-row">
      {/* While a profile is open, this window runs waiting lessons' code in its sandbox so they can be published. Only at the computer. */}
      {remote === false && <CodeChecks />}
      <aside className="on-ink relative flex shrink-0 flex-col border-ink-raised bg-ink text-ink-fg md:sticky md:top-0 md:h-screen md:w-64 md:border-r">
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3 md:pb-6">
          <NavLink to="/" className="flex items-center gap-2.5 rounded-xl" aria-label="PACE, home">
            <Logo />
            <span className="font-display text-[22px] font-extrabold tracking-wide">PACE</span>
          </NavLink>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-3 md:block md:space-y-1 md:pb-0" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `group flex min-h-11 shrink-0 items-center gap-3 rounded-2xl px-3.5 text-[15px] font-semibold transition-colors ${
                  isActive ? 'bg-ink-raised text-ink-fg [&_svg]:text-spark' : 'text-ink-muted hover:bg-ink-raised/60 hover:text-ink-fg'
                }`
              }
            >
              <Icon className="size-[19px]" aria-hidden />
              {label}
            </NavLink>
          ))}
        </nav>
        {/* On a phone the profile sits beside the logo; on a wide window, at the foot of the sidebar. */}
        <div className="absolute top-3 right-3 md:static md:mt-auto md:px-3 md:pt-4 md:pb-4">
          <button
            onClick={onSwitch}
            className="flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-ink-raised"
            data-testid="switch-profile"
            title="Switch profile"
            aria-label={`${profile.displayName}: ${profiles.length > 1 ? 'switch profile' : 'profiles'}`}
          >
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-cta font-display text-base font-bold text-cta-fg">
              {initial(profile.displayName)}
            </span>
            <span className="hidden min-w-0 md:block">
              <span className="block truncate text-[15px] font-semibold">{profile.displayName}</span>
              <span className="block text-xs text-ink-muted">{profiles.length > 1 ? 'Switch profile' : 'Profiles'}</span>
            </span>
          </button>
        </div>
      </aside>
      <main className="page-glow min-w-0 flex-1">
        <div className="mx-auto max-w-5xl px-5 py-8 md:px-10 md:py-11">
          <Routes>
            <Route path="/" element={<Today profile={profile} />} />
            <Route path="/skills" element={<SkillsList />} />
            <Route path="/skills/new" element={<NewSkill profile={profile} />} />
            <Route path="/skills/:id" element={<SkillPage />} />
            <Route path="/lessons/:lessonId" element={<LessonPage />} />
            <Route path="/checks/:probeId" element={<QuickCheckPage />} />
            <Route path="/review/:sessionId" element={<ReviewPage />} />
            <Route path="/exam/:attemptId" element={<ExamPage />} />
            <Route path="/unit-check/:checkId" element={<UnitCheckPage />} />
            <Route path="/progress" element={<ProgressPage />} />
            <Route path="/transfer/:skillId/:nodeKey" element={<TransferPage />} />
            <Route path="/learn" element={<HowYouLearn />} />
            <Route path="/learn/activity/:part" element={<ActivityPage />} />
            <Route path="/settings/grader-check" element={<GraderCheckPage />} />
            <Route path="/settings/*" element={<Settings profile={profile} onProfileDeleted={onProfileDeleted} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}

/** Tells the owner when the app is already open in another window (spec/06 §6.1). */
function useOtherWindow(): boolean {
  const [other, setOther] = useState(false);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('pace-window');
    channel.onmessage = (e) => {
      if (e.data === 'hello') channel.postMessage('here');
      if (e.data === 'here') setOther(true);
    };
    channel.postMessage('hello');
    return () => channel.close();
  }, []);
  return other;
}

/**
 * Everything this window holds for a profile, thrown away: what its pages fetched, and what they were
 * in the middle of sending. Only the list of profiles is kept, which belongs to nobody. Called at every
 * change of profile, so that no page of the next profile can be handed a row of the last one's.
 */
function forgetProfile(qc: QueryClient): void {
  const profiles = (query: { queryKey: readonly unknown[] }): boolean => query.queryKey[0] !== 'profiles';
  void qc.cancelQueries({ predicate: profiles });
  qc.removeQueries({ predicate: profiles });
  qc.getMutationCache().clear();
}

/**
 * Whose page each entry of the Back and Forward list is. The browser keeps that list and nothing can
 * empty it, so every entry carries the profile it was opened under, in the entry's own state beside
 * the router's ('' while nobody is open). `undefined`: the entry has never been shown by this app.
 */
const OWNER = 'paceProfile';
const entryOwner = (): string | undefined => {
  const state = window.history.state as Record<string, unknown> | null;
  return typeof state?.[OWNER] === 'string' ? (state[OWNER] as string) : undefined;
};
const claimEntry = (owner: string): void => {
  if (entryOwner() !== owner) window.history.replaceState({ ...(window.history.state as object | null), [OWNER]: owner }, '');
};

/**
 * True when the page the browser is on was opened under another profile, or with nobody open: reached by
 * Back or Forward after a change of profile, or by loading the app again after the profile was changed
 * in another window. Such a page is never drawn. Its entry is turned into Today for whoever is open now.
 */
function useOwnPagesOnly(activeId: string | null): boolean {
  const location = useLocation();
  const arrivedBy = useNavigationType();
  const navigate = useNavigate();
  const owner = activeId ?? '';
  // The first page this document shows may have no owner yet: a link typed into the address bar, or the app just opened.
  const first = useRef(true);
  const found = entryOwner();
  // An entry with no state at all is one the browser has only just made, inside this page: an address that differs
  // from the open one only after its "#". Every entry this app has drawn carries its owner, so it is not an old one.
  const made = window.history.state === null;
  // A page the app has just moved to is the open profile's own. One the browser moved to must already say so.
  const own = arrivedBy !== 'POP' || found === owner || (found === undefined && (first.current || made));
  // An own page is marked as soon as it is drawn.
  useLayoutEffect(() => {
    if (own) claimEntry(owner);
  }, [location.key, owner, own]);
  // Another profile's is left: after the layout effects, because on the first draw of a freshly loaded page the
  // router only starts listening in its own layout effect, and a move made before that changes the address and nothing else.
  useEffect(() => {
    first.current = false;
    if (!own) void navigate('/', { replace: true });
  }, [location.key, owner, own, navigate]);
  return !own;
}

function Root() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const profiles = useQuery({ queryKey: ['profiles'], queryFn: api.profiles, retry: 1 });
  const [activeId, setActiveId] = useState<string | null>(getActiveProfileId());
  const otherWindow = useOtherWindow();
  const foreign = useOwnPagesOnly(activeId);

  // A heartbeat, so the server knows a window is open and doesn't shut itself down.
  useEffect(() => {
    const timer = setInterval(() => void api.ping().catch(() => {}), 60_000);
    return () => clearInterval(timer);
  }, []);

  const choose = (p: ProfileDto | null) => {
    const next = p?.id ?? null;
    if (next === getActiveProfileId()) return;
    // The open profile's pages come off the screen first, while it is still the one open: what a page sends as it
    // closes (the last save of a draft) goes out as that profile.
    flushSync(() => setActiveId(null));
    // From here every answer still on its way to those pages is thrown away, and so is all they had fetched.
    setActiveProfileId(next);
    forgetProfile(qc);
    // The next profile starts on Today, in place of the page that was open: that address was the last profile's.
    void navigate('/', { replace: true });
    setActiveId(next);
  };

  if (profiles.isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-3 text-muted">
        <Logo /> Starting…
      </div>
    );
  }
  if (profiles.isError || !profiles.data) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <Notice tone="danger" title="The app can’t reach its local server">
          {(profiles.error as Error | null)?.message ?? 'Unknown error.'} Close this window and open PACE again from its shortcut.
        </Notice>
      </main>
    );
  }

  const list = profiles.data;
  const active = list.find((p) => p.id === activeId) ?? null;
  const created = (p: ProfileDto) => {
    qc.setQueryData<ProfileDto[]>(['profiles'], [...list, p]);
    choose(p);
  };

  return (
    <>
      {otherWindow && (
        <div className="bg-warn-soft px-5 py-2 text-center text-sm font-medium text-warn" role="status">
          PACE is also open in another window. Both work, but it’s simpler to use one.
        </div>
      )}
      {list.length === 0 ? (
        <Welcome onCreated={created} />
      ) : !active ? (
        <ProfilePicker profiles={list} onPick={choose} onCreated={created} />
      ) : foreign ? null : (
        <Shell
          // A profile's pages are never reused for another: every piece of state in them starts again.
          key={active.id}
          profile={active}
          profiles={list}
          onSwitch={() => choose(null)}
          onProfileDeleted={() => {
            choose(null);
            void qc.invalidateQueries({ queryKey: ['profiles'] });
          }}
        />
      )}
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/dev/render" element={<DevRender />} />
        <Route path="/dev/widgets" element={<DevWidgets />} />
        <Route path="*" element={<Root />} />
      </Routes>
    </BrowserRouter>
  );
}
