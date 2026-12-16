# Contributing

Thanks for helping out! Bug fixes and small improvements are welcome.

## Getting Started

```bash
npm install
npm run dev         # http://localhost:8787
npm test            # Run before every pull request
```

There's no build step. The front end is plain HTML, CSS and JS in `public/`, and the Fastify API is in `src/app.js`.

## Pull Requests

- Keep each pull request to one change.
- Add or update a test in `tests/` if you change how the API or the draw works.
- Never commit a `.env` file or SQLite database files.
- Don't add tracking, analytics or new third-party scripts.
