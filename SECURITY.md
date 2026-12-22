# Security

PACE is an early project. It runs a small server on your own computer, stores your learning data there, and can hold an API key.

## Report a weakness

Please report it privately: on this repository's **Security** tab, choose **Report a vulnerability**. Don't open a public issue for it, and don't include real API keys or personal data. Say which version or commit you used, what an attacker could do, and the steps to show it.

There is no guaranteed reply time and no bounty. Only the latest version gets fixes.

## What PACE is meant to protect against

- A website open in your browser reading or changing your PACE data.
- Another device reaching PACE without being paired.
- AI-written lessons, course files or documents running code outside the code sandbox.
- An API key being shown again after it is saved, or sent to a service it was not saved for.

A way around any of these is a weakness worth reporting. `docs/ARCHITECTURE.md` and `spec/12-privacy-security.md` say how each is done.

## Known limits

- **Programs running as your own Windows user can read PACE's data.** Encrypting keys for your Windows account stops other accounts, not a program you run yourself.
- **Profiles are not private** from other people who use the same Windows account, or from a paired device.
- **A paired device's sign-in goes to every HTTPS address on the same Tailscale name.** Publish nothing there that you don't trust.
- **An imported profile's unfinished work goes on.** It asks your AI service for what was still waiting, inside your daily limit. Only import profile files you trust.
- **Another Windows account on the same computer** could start a program on PACE's port before PACE does, and show you a page that looks like it.
- **The installer is not signed** and does not update itself. Build it from the source yourself.
