# Bug report widget for Angular

Source: https://kensaur.us/mushi-mushi/docs/quickstart/angular

---
title: Bug report widget for Angular
description: "Free, open-source bug report widget for Angular 17+: one provideMushi() call registers the service and error handler, so errors and reports reach your queue."
---

# Bug report widget for Angular

This page adds a report button to an Angular 17+ app. When something breaks,
your users tap it and write one sentence. You get the likely cause in plain
English, with a fix your AI editor can apply. Uncaught errors are reported
too.

The steps match the [React quickstart](/quickstart/react); only the install
and the start-up call differ.

## Get your project ID and API key

The SDK needs two values from a Mushi Mushi project.

- **By hand:** [create a free account](https://mushi.kensaur.us/signup?src=quickstart-angular)
  (no card) and create a project. The panel that opens shows the **project ID**
  and an **API key** that starts with `mushi_`. Copy the key now: it is shown
  once. You can mint another under **Set up → Make an app key**.
- **Self-hosting?** Your own console gives you the same two values, and your
  app needs [your server's address](/concepts/credentials#api-endpoint) too.

Angular keeps them in an environment file, shown below. The setup wizard
(`npx mushi-mushi`, from version 0.54.0 of the CLI) writes both values to
`src/environments/mushi.ts` and prints the code that uses them.

## Install and register

```bash
pnpm add mushi-mushi
```

Angular CLI does not expose `import.meta.env`, so keep the project ID and the
public API key in an environment file (`ng generate environments` creates one):

```ts filename="src/environments/environment.ts"
export const environment = {
  mushiProjectId: 'YOUR_PROJECT_ID',
  mushiApiKey: 'mushi_...', // public report:write key, safe to ship in the bundle
}
```

Register Mushi Mushi once in your app config. `provideMushi()` provides
`MushiService`, routes uncaught errors to Mushi Mushi through Angular's
`ErrorHandler`, and starts the SDK at startup:

```ts filename="src/app/app.config.ts"
import { type ApplicationConfig } from '@angular/core'
import { provideMushi } from 'mushi-mushi/angular'
import { environment } from '../environments/environment'

export const appConfig: ApplicationConfig = {
  providers: [
    provideMushi({ projectId: environment.mushiProjectId, apiKey: environment.mushiApiKey }),
  ],
}
```

**You'll see:** a small report button in the corner of your app after `ng serve` reloads.

  **1.0.2 and earlier:** `provideMushi()` did not return Angular providers,
  and the package needed the JIT compiler in production builds. Upgrade to
  1.0.3 or later. If you cannot, register the providers by hand:

  ```ts snippet-skip="1.0.2 fallback; the same file as the example above"
  import { ErrorHandler, type ApplicationConfig } from '@angular/core'
  import { MUSHI_CONFIG, MushiErrorHandler, MushiService, type MushiConfig } from 'mushi-mushi/angular'
  import { environment } from '../environments/environment'

  const mushiConfig: MushiConfig = {
    projectId: environment.mushiProjectId,
    apiKey: environment.mushiApiKey,
  }

  export const appConfig: ApplicationConfig = {
    providers: [
      { provide: MUSHI_CONFIG, useValue: mushiConfig },
      { provide: MushiService, useFactory: (config: MushiConfig) => new MushiService(config), deps: [MUSHI_CONFIG] },
      { provide: ErrorHandler, useFactory: (mushi: MushiService) => new MushiErrorHandler(mushi), deps: [MushiService] },
    ],
  }
  ```

Report from a component:

```ts filename="src/app/feedback-button.component.ts"
import { Component, inject } from '@angular/core'
import { MushiService } from 'mushi-mushi/angular'

@Component({
  selector: 'app-feedback-button',
  template: '<button type="button" (click)="reportIssue()">Report a bug</button>',
})
export class FeedbackButtonComponent {
  private readonly mushi = inject(MushiService)

  async reportIssue() {
    await this.mushi.report({ description: 'Something feels off on this page', category: 'bug' })
  }
}
```

With the code above, Mushi Mushi counts visits. Say so in your privacy page, or turn it off with
`analytics: { enabled: false }` ([what is sent](/security/what-leaves-the-browser#without-a-report)).
The setup command `npx mushi-mushi` asks you first. With `--yes` it asks nothing and leaves visits off.

API detail: [`mushi-mushi/angular`](/sdks/angular). Widget behavior: [`mushi-mushi`](/sdks/web).
