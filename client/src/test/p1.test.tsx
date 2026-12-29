import React from 'react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { INTRO_SEEN_KEY, OwlIntroOverlay, shouldPlayIntro } from '../components/brand/OwlIntroOverlay';
import { LandingPage } from '../pages/LandingPage';
import { OAuthButtons } from '../components/auth/OAuthButtons';

describe('Vigilante UI Components & Landing Guarantees', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('animates both outer ring and clipped owl outline synchronously for Weak / Strong / empty', async () => {
    const user = userEvent.setup();
    const Wrapper: React.FC = () => {
      const [pwd, setPwd] = React.useState('');
      return (
        <div>
          <input
            aria-label="Password"
            value={pwd}
            onChange={(e) => setPwd(e.target.value)}
          />
          <OwlPasswordMeter password={pwd} />
        </div>
      );
    };

    render(<Wrapper />);

    const input = screen.getByLabelText('Password');
    const label = () => screen.getByTestId('password-strength-label');
    const fill = () => screen.getByTestId('owl-clipped-fill');

    expect(label()).toHaveTextContent('Enter a password');
    expect(fill().getAttribute('height')).toBe('0');

    await user.type(input, '123456');
    expect(label()).toHaveTextContent('Weak');
    expect(fill().getAttribute('fill')).toBe('var(--need)');

    await user.clear(input);
    await user.type(input, 'Obsidian#Owl!Guardrail99');
    expect(label()).toHaveTextContent('Strong');
    expect(fill().getAttribute('fill')).toBe('var(--gold)');

    await user.clear(input);
    expect(label()).toHaveTextContent('Enter a password');
    expect(fill().getAttribute('height')).toBe('0');
  });

  it('plays the owl intro once, supports Skip intro and Escape, sets persistent flag, and has zero Replay intro controls', () => {
    vi.useFakeTimers();
    expect(shouldPlayIntro()).toBe(true);

    const onDone = vi.fn();
    render(<OwlIntroOverlay onDone={onDone} />);

    expect(screen.getByRole('button', { name: /Skip intro/i })).toBeInTheDocument();
    expect(screen.queryByText(/Replay intro/i)).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    vi.advanceTimersByTime(350);

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(INTRO_SEEN_KEY)).toBe('1');
    expect(shouldPlayIntro()).toBe(false);
    vi.useRealTimers();
  });

  it('cross-dissolves OwlIntroOverlay cleanly once when nearing end of intro video', () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    const { container } = render(<OwlIntroOverlay onDone={onDone} />);

    const video = container.querySelector('video')!;
    expect(video).toBeTruthy();
    expect(video.getAttribute('src')).toBe('/assets/vigilante-intro.mp4');

    Object.defineProperty(video, 'duration', { value: 2.0, configurable: true });
    Object.defineProperty(video, 'currentTime', { value: 1.75, configurable: true });
    fireEvent.timeUpdate(video);
    fireEvent.ended(video);

    vi.advanceTimersByTime(350);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(INTRO_SEEN_KEY)).toBe('1');
    vi.useRealTimers();
  });

  it('shows the start page with how a night goes, what to rely on and the questions', () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Clock out with tech debt. Wake up to clean PRs.' })).toBeInTheDocument();
    for (const name of ['How a night goes', 'What you can rely on', 'Questions']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(screen.getAllByRole('link', { name: 'Get started' })[0]).toHaveAttribute('href', '/signup');
  });

  it('starts the intro without sound where the browser asks for a click first, and offers the sound', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValueOnce(new Error('NotAllowedError')).mockResolvedValue();
    const { container } = render(<OwlIntroOverlay onDone={vi.fn()} />);
    const button = await screen.findByRole('button', { name: 'Turn sound on' });
    const video = container.querySelector('video')!;
    expect(video.muted).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);
    fireEvent.click(button);
    expect(video.muted).toBe(false);
    expect(button).not.toBeInTheDocument();
    play.mockRestore();
  });

  it('renders both GitHub and Google OAuth options and displays setup hint on unconfigured redirect', () => {
    render(
      <MemoryRouter>
        <OAuthButtons mode="login" initialErrorCode="google_not_configured" />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /Log in with GitHub/i })).toHaveAttribute(
      'href',
      '/api/auth/github',
    );
    expect(screen.getByRole('link', { name: /Log in with Google/i })).toHaveAttribute(
      'href',
      '/api/auth/google',
    );
    expect(screen.getByText('Google is not set up on your server yet')).toBeInTheDocument();
    expect(screen.getByText(/GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/)).toBeInTheDocument();
    expect(screen.getByText(/\/api\/auth\/google\/callback/i)).toBeInTheDocument();
  });
});
