# Security policy

## Reporting a vulnerability

Report it privately through GitHub: open the **Security** tab of [newtalaria/talaria-js-sdk](https://github.com/newtalaria/talaria-js-sdk/security/advisories/new) and choose **Report a vulnerability**. Please don't open a public issue or pull request for a security problem.

Include the package and version, what an attacker can do, and the steps to reproduce. Never include a live Talaria API key; revoke any key that was exposed and use a fresh test key.

We acknowledge reports within 3 working days and aim to ship a fix within 30 days, sooner for anything that leaks data or keys.

## Supported versions

Fixes land on `main` and ship in the next release of each affected package. Older releases are not patched; upgrade to the latest.

## What the SDK does to protect data

- Init never throws, and a bad or missing key leaves the SDK disabled with one warning (the key shown at most 8 characters).
- Values under credential-like keys (password, secret, token, API key, authorization, cookie, card number and similar) in tags, extra data and breadcrumbs are replaced with `[Filtered]` before anything is sent. Use `beforeSend` to remove more.
- Client SDKs accept only publishable `tal_pk_` keys; secret `tal_sk_` keys belong on servers.
