# Elsewhere

A responsive travel-discovery website with a small Node.js backend for shared
reviews and callback requests.

## Run locally

Requires Node.js 20 or newer. No third-party packages are needed.

```sh
npm start
```

Open [http://localhost:3000](http://localhost:3000). The site and API are
served from the same origin. Set `PORT` to change the listening port.

## What works

- Four responsive sections: overview, trip search, support, and traveler
  reviews, plus the optional trip-preference quiz.
- Flight searches open Google Flights with the selected origin, destination,
  and dates. Elsewhere does not provide live flight data, sell tickets, or
  process payments.
- Reviews are validated and saved on the server, so they are visible to other
  visitors.
- Callback requests are saved on the server. They are forwarded to a support
  integration only when `CONTACT_WEBHOOK_URL` is configured; otherwise the
  site tells the visitor that support has not been notified.
- Server data is stored in `data/` by default. Set `DATA_DIR` to use a
  persistent storage location when deploying.

## Support notifications

Set `CONTACT_WEBHOOK_URL` in the server environment to an HTTPS endpoint that
accepts JSON POST requests. The endpoint receives
`{ "event": "callback_request", "id": "...", "name": "...", "contact": "...", "topic": "...", "message": "...", "createdAt": "..." }`.
Keep the webhook URL private. Callback requests remain stored in the server's
`contacts.json` data file whether or not webhook delivery is configured.

## Deployment

Deploy this as a Node.js web service with Node 20+, run `npm start`, and
configure a persistent volume for `DATA_DIR`. Configure `CONTACT_WEBHOOK_URL`
with your support provider's webhook URL before promising callbacks. Use HTTPS
and add bot protection, a privacy policy, and review moderation before
accepting public submissions at scale.
