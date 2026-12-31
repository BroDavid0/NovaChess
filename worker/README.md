# Cloudflare backend

`index.js` is the Cloudflare Worker and Durable Object server. It uses the same
client protocol as `server.js`, but persists accounts and rooms in Durable Object
storage and uses alarms instead of a Node clock interval.

Deploy with `npx wrangler deploy` after signing in with `npx wrangler login`.
The `.assetsignore` file prevents private server files and `data/` from being
uploaded as static assets.
