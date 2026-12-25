# Security

This is a personal project, with no support or release schedule. Fixes go to the latest `main` only.

## Reporting a problem

Use GitHub's private vulnerability reporting: the **Security** tab, then **Report a vulnerability**.
Please don't open a public issue, and don't include real messages, recovery keys or access tokens.

## What it assumes

The README's [Security](README.md#security) section says what is protected and what isn't. In short:

- It runs on your own computer, at `http://localhost:5180`. Hosting it for others takes the steps in
  [Before serving publicly](README.md#before-serving-publicly).
- Your browser ties the saved session and keys to that address. Whatever program answers there can use
  them, so another program that takes the port, while the app's server is stopped for instance, can read
  your account. Don't use it on a computer shared with people you don't trust.
- Someone who can copy your browser profile, or run code as you, is not defended against.
- It has not had an independent security audit.
