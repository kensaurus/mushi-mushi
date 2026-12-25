---
"@mushi-mushi/cli": minor
"mushi-mushi": patch
---

With your own server, the setup now makes sure your app sends its reports there.

If you run your own server and set up Expo, React Native, Node, Express, Fastify, Hono, Nuxt, Remix, Astro, Create React App or Capacitor with an earlier version, run `mushi doctor` once. Your app may still be sending its reports to our hosted server. You can also check the address in your app's Mushi Mushi settings. Until it names your server, reports may have gone to ours.

The code the setup prints passes the address on for the SDKs that do not read it from the env file: Expo, React Native, Node (Express, Fastify, Hono), Nuxt, Remix, Astro, Create React App and the Capacitor plugin. `mushi connect` writes the address to the env file and prints the same line, and `mushi doctor` says when your app would still send to the hosted server.
