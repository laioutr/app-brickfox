# @laioutr/app-brickfox

Connects [brickfox](https://www.brickfox.de) to a [Laioutr](https://laioutr.com) project. **So far it only checks the connection; nothing is synchronised yet.** It is being
built to bring brickfox's catalogue, prices and stock into Productr, where they are kept; the app itself stores nothing.

It is one package: its settings, its tasks and, where a storefront needs a live answer of brickfox, its server routes.
There is no service, database or admin of its own.

| Part                       | Where                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------- |
| Settings, each with a Test | `laioutr.manifest.json`; filled in under the environment's Configuration                |
| Tasks                      | `src/runtime/server/tasks`; run by Laioutr Cloud, shown on the environment's Tasks page |
| brickfox's API             | `src/runtime/server/brickfox`                                                           |
| Productr's public API      | `src/runtime/server/productr`                                                           |

## Setting it up

1. Install the app in an environment on Laioutr Cloud. Tasks run nowhere else.
2. Fill in the access brickfox gave you for one sales channel. Use it in one environment only.
3. In Productr, an Owner or a Developer issues a plain API token with the connected system `brickfox` and the scopes the settings name.
   Product attributes are then written as brickfox's, and one a person set in Productr stays in front of them. Prices,
   stock and categories have no such protection: the last write counts. The token ends after 366 days at the latest, and
   earlier when the person who issued it leaves the organization or loses access to Productr's API. Neither the Test nor the task proves its write scopes or its connected system.
4. Deploy the environment: a changed setting takes effect with the next deployment.
5. Open Tasks and run `brickfox.check-connection`. It changes nothing on either side.

## Tasks

| Task               | What it does                                                     |
| ------------------ | ---------------------------------------------------------------- |
| `check-connection` | Signs in at brickfox and at Productr and reads one thing of each |

## What brickfox's API does that surprises

Its documentation: https://connect.bb2.brickfox.io/

- **Categories, brands, products and price-stock have to be read with `acknowledge=1`**, by the tasks to come. Without it a page counts as
  collected as soon as brickfox answers, and its changes are not handed out again.
- With it, a read with `cursor` acknowledges the page before, and a read without goes on at the last acknowledged page, so
  brickfox keeps the position.
- `orderstatus` acknowledges only through `cursor`, so the check reads that list and sends none.
- There is one position per list and access: two environments on the same access would take changes from each other.

## Developing

```sh
sed "s|NPM_LAIOUTR_TOKEN|<your token for npm.laioutr.cloud>|" .npmrc.config > .npmrc
pnpm install
pnpm dev:prepare
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

The `@laioutr-core` packages come from Laioutr's own registry and have a licence of their own; the token for it is in your
project's settings in the Cockpit. A pull request from a fork gets no token, so its checks are skipped and a maintainer runs
them before merging.

`.npmrc` holds your token and is never committed. The package is not published yet: `private` is true until its first
release. A change that users of the app notice comes with a changeset (`pnpm changeset`).

MIT licensed.
