// The pairing screen's script: one try at the code, and nothing else. It is a plain file, not part
// of the app's bundle, because the app itself is not sent to a device until that device is paired.
(() => {
  'use strict';
  const form = document.getElementById('pair');
  const input = document.getElementById('code');
  const button = document.getElementById('go');
  const status = document.getElementById('status');

  const say = (text, kind) => {
    status.textContent = text;
    status.className = kind || '';
  };

  // Opens the app where this page is: the address is kept, so a link to a lesson still lands on it.
  const openApp = () => window.location.replace(window.location.href);

  // A device that is already paired can land here when it followed a link from another site: its
  // browser holds the pairing back on that first request. Asking from this page sends it. Done at
  // most once in a while, so a browser that will not send it cannot be sent round in a circle.
  const BOUNCED = 'pace.pair.bounced';
  const lastBounce = () => {
    try {
      return Number(window.sessionStorage.getItem(BOUNCED) || 0);
    } catch {
      return Date.now();
    }
  };
  fetch('/api/remote/pairing', { cache: 'no-store', credentials: 'same-origin' })
    .then((res) => (res.ok ? res.json() : null))
    .then((state) => {
      if (!state || state.paired !== true || Date.now() - lastBounce() < 15000) return;
      try {
        window.sessionStorage.setItem(BOUNCED, String(Date.now()));
      } catch {
        return;
      }
      openApp();
    })
    .catch(() => {});

  // Shown as "1234 5678" while it is typed.
  input.addEventListener('input', () => {
    const digits = input.value.replace(/[^0-9]/g, '').slice(0, 8);
    input.value = digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits;
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const code = input.value.replace(/[^0-9]/g, '');
    if (code.length !== 8) {
      say('The code has eight digits.', 'bad');
      input.focus();
      return;
    }
    button.disabled = true;
    say('Checking…', '');
    fetch('/api/remote/pair', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
      .then((res) => {
        if (res.ok) {
          say('Paired. Opening PACE…', 'good');
          openApp();
          return;
        }
        button.disabled = false;
        if (res.status === 429) say('Too many wrong codes. Pairing is paused for a few minutes. Ask at the computer.', 'bad');
        else if (res.status === 403) say('That code did not work. A code lasts five minutes, works once, and is cancelled after five wrong tries. Check it, or make a new one at the computer.', 'bad');
        else say('PACE could not be reached. Check that it is open on the computer, then try again.', 'bad');
        input.focus();
        input.select();
      })
      .catch(() => {
        button.disabled = false;
        say('PACE could not be reached. Check that it is open on the computer and that Tailscale is on, then try again.', 'bad');
      });
  });
})();
