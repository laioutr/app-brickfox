# @laioutr/app-brickfox

Connects [brickfox](https://www.brickfox.de) to a [Laioutr](https://laioutr.com) project. It brings
brickfox's categories, products, prices and stock into Productr, hands Checkoutr's orders over to brickfox and brings their
shipments and returns back. The app itself stores nothing.

It is one package: its settings, its tasks and, where a storefront needs a live answer of brickfox, its server routes.
There is no service, database or admin of its own.

| Part                       | Where                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------- |
| Settings, each with a Test | `laioutr.manifest.json`; filled in under the environment's Configuration                |
| Tasks                      | `src/runtime/server/tasks`; run by Laioutr Cloud, shown on the environment's Tasks page |
| brickfox's API             | `src/runtime/server/brickfox`                                                           |
| Productr's public API      | `src/runtime/server/productr`                                                           |
| Checkoutr's process API    | `src/runtime/server/checkoutr`                                                          |

## Setting it up

1. Install the app in an environment on Laioutr Cloud. Tasks run nowhere else.
2. Fill in the access brickfox gave you for one sales channel. Use it in one environment only.
3. In Productr, an Owner issues a plain API token with the connected system `brickfox` and the scopes the settings name.
   Product attributes are then written as brickfox's, and one a person set in Productr stays in front of them. Prices,
   stock and categories have no such protection: the last write counts. The token ends after 366 days at the latest, and
   earlier when the person who issued it leaves the organization or loses access to Productr's API. Neither the Test nor the task proves its write scopes or its connected system.
4. In Productr, make the family new products go to, with an attribute for each value you want from brickfox (see
   [Products](#products)), and a family variant if products have several variants. Fill in their keys in the settings.
5. For prices, name the price lists they go to in the settings, and for stock make a source in Productr for each warehouse (see
   [Prices and stock](#prices-and-stock)).
6. Deploy the environment: a changed setting takes effect with the next deployment.
7. Open Tasks and run `brickfox.check-connection`. It changes nothing on either side, and names every setting
   that does not fit Productr. While nothing of the access of steps 2 and 3 is filled in, the scheduled tasks do nothing, say so in
   their log and show as completed. With only a part of it they fail and name the rest.
8. Run `brickfox.sync-categories`, or wait for the next hour. The first run takes every category. The products follow by
   themselves once it is through, and the prices and stock after them.

9. For orders, issue a token in Checkoutr with the scopes the settings name and choose the day they begin (see
   [Orders](#orders)). Before the first one, agree with brickfox support on the payment and shipping methods of the channel.

### Taking it out

Removing the app stops its tasks with the next deployment. **Its tokens stay valid until they end**: revoke the ones you made
for it, in Productr and in Checkoutr under API access. What it wrote stays in Productr, Checkoutr and brickfox; orders it has
not handed over are yours to enter in brickfox. Best remove it once those it has are shipped: Checkoutr hears of no shipment
after that, the buyer gets no tracking number, and money taken at shipment has to be captured on the order's page before the
authorisation ends.

## Tasks

| Task                | When                                   | What it does                                                      |
| ------------------- | -------------------------------------- | ----------------------------------------------------------------- |
| `check-connection`  | by hand                                | Signs in at every side that is set up and checks the settings     |
| `sync-categories`   | hourly, everything on Sunday           | Takes brickfox's changed categories over into Productr            |
| `sync-products`     | every 15 minutes, everything on Sunday | Takes brickfox's changed products and variants over into Productr |
| `sync-prices`       | every 5 minutes, everything on Sunday  | Takes brickfox's changed prices and stock over into Productr      |
| `hand-over-orders`  | every 5 minutes                        | Hands Checkoutr's paid orders over to brickfox                    |
| `sync-order-status` | every 5 minutes                        | Takes what brickfox shipped and got back over into Checkoutr      |

### Categories

- They live in one tree of Productr, below the category `brickfox`. A category's key is made of brickfox's id, so do not
  give a key that starts with `brickfox-` to a category of your own.
- Names and descriptions follow brickfox in the languages it sends; other languages stay as they are in Productr. The
  address is set once, from the name and the id, and never changed afterwards.
- A description emptied in brickfox stays in Productr.
- A category deleted in brickfox is only reported in the run's log: remove it in Productr yourself.
- A category Productr refuses is reported in the log and passed over. A run names the first 50 refusals and deletions and
  counts them all. A category whose parent has not come yet sits at the top until
  a run brings both, the full one on Sunday at the latest.
- Until the first import is through, the tree is called "brickfox (first import not finished)" and every run reads
  everything; then "brickfox (products not imported yet)" until the first products are in, and "brickfox (prices not imported
  yet)" or "brickfox (prices being imported)" whenever all prices are read, as after new variants. The app reads the name to know where it stands: do not rename
  the tree.
- **Known limit:** Productr hands out at most 200 KB of a tree at once, and the app fills 160 KB of it: about 400 categories without descriptions, far fewer
  with long ones. The task stops before the tree grows past that, says so, and takes nothing further.

### Products

- **New products go into the one family of the settings**, with the code `brickfox-<brickfox's id>-product`. A product with
  several variants needs the family variant of the settings, and each variant a value for its axes.
- **A value goes to the attribute of the same key.** Case, spaces, `-` and `_` do not count, so `short_description` is
  `shortDescription` and `Größe` is `groesse`. What has no attribute in the family is left out, and the run's log names
  its key. Beside the attributes and options named in brickfox these are brought: `name`, `shortName`, `description`,
  `shortDescription`, `seoTitle`, `seoDescription`, `seoKeywords`, `brand` (the manufacturer where there is no brand
  name), `manufacturer`, `manufacturerItemNumber`, `isbn`, `customsTariffNumber`, `width`, `height`, `length`,
  `weight`, `packageWidth`, `packageHeight`, `packageLength` and `packageWeight`.
- A value that does not fit its attribute (a text for a number, an EAN with a wrong check digit) is left out and reported,
  and so is one Productr refuses (a rule of the attribute, an EAN another variant has); the rest of the product is taken.
- **The value of an axis is set once.** A colour changed in brickfox after the variant was made is reported: change it in
  Productr.
- A product first made with one variant that has no value for the axes stays a product without variants: Productr takes no
  second one for it, and the refusal is reported. Delete it in Productr to have it made again.
- An attribute the product itself carries takes a value of its variants only where they all agree.
- **A SKU Productr already holds is taken over**: the variant is linked to brickfox and keeps its product, code and family; what its
  family has no attribute for is left out.
- A changed SKU is corrected in Productr, and the EAN with it. An EAN changed alone is not, nor is a SKU that another
  variant in Productr holds. Past the first 20 variants of a product a changed SKU is only reported.
- A variant that is not active in brickfox is not made; a product none of whose variants is active is switched off.
- **Whether a product is on or off follows brickfox**: one a person switched off in Productr is on again with its next change
  in brickfox, or on Sunday.
- A variant deleted and made anew in brickfox with the same SKU is refused and reported while Productr's is linked to the
  old one: remove that link or variant in Productr.
- A product deleted in brickfox is switched off, never deleted. One that was taken over by its SKU, and a deleted variant,
  are only reported: change them in Productr yourself.
- A value emptied in brickfox stays in Productr.
- A variant Productr refuses is reported with the reason and comes again when it changes in brickfox, on Sunday. The
  full read of Sunday is started once, at 03:03 UTC; a run still going on then takes its place. A run names the first 50 problems and counts them all.
- Images are not brought yet.
- **New variants have all prices and stock read again** by the next run of `sync-prices`, because brickfox hands each out once
  and perhaps before Productr has the variant. A read that is going on is finished first. Until it is through, changed prices
  and stock wait for their place in it: in a large catalogue that is longer than five minutes.

#### What brickfox is told

After each page brickfox is told what became of every product and variant that went to Productr, and shows it there:

| Code                  | Where                       | Meaning                                                                    |
| --------------------- | --------------------------- | -------------------------------------------------------------------------- |
| none                  | product, variant: info      | Taken over into Productr                                                   |
| `values-left-out`     | product, variant: warning   | Taken over without the values the message names                            |
| `sku-not-changed`     | variant: warning            | The SKU could not be changed in Productr                                   |
| `variant-not-removed` | variant: warning            | Deleted in brickfox; remove it in Productr                                 |
| `change-refused`      | product, variant: warning   | Productr refused a new SKU or EAN, or the switching off                    |
| `productr-<problem>`  | variant: error              | Productr refused the variant, for the problem it names                     |
| `product-not-found`   | variant: error              | A new variant whose product was not found in Productr                      |
| `mapping-failed`      | product: error              | The project's own mapping failed; the reason stands in the task's log only |
| `no-variants`         | product: error              | It came without variants, or without usable ids for them                   |
| `variants-refused`    | product: error that follows | Productr refused every variant that was sent of it                         |

- The codes stay the same, because brickfox groups errors by them.
- **The channel's id the app reports is brickfox's own.** brickfox keeps what is reported there as the id it sends from then on,
  and the variants in Productr and the orders are linked by it.
- A deleted product is confirmed once it is off in Productr. One that is not found there is not confirmed, nor is one with the id
  of a variant Productr holds, nor a deleted variant: brickfox takes the word on a product and on a variant by the same action.
- Nothing is told of a variant that is not active and not in Productr, or of one your mapping leaves out.
- Productr does not say which variant holds a SKU. So where another one has the new SKU, or the EAN alone changed, the variant is
  reported as taken over.
- Prices and stock Productr refuses stand in the log of `sync-prices` only.
- brickfox not taking a report never stops the products. It is sent once more at the end of the run, and the task's log counts what
  stayed untold.

#### A mapping of your own

A server plugin of the storefront can change what is sent for each product, before it goes to Productr:

```ts
// server/plugins/brickfox.ts
export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('brickfox:product', ({ product, rows }) => {
    for (const row of rows) if (row.family) row.family = 'shoes';
  });
});
```

`product` is brickfox's record as it came, `rows` one row per variant with the column names of Productr's import. Change
`rows` in place; empty it to leave the product out. `family` is there only on the row of a new product, and only the
attributes of the family in the settings are filled in: add those of another family yourself. A mapping that throws leaves
its product out, with its message in the log.

After brickfox refuses the email or the password, a run does not send them again in its retries, but the next scheduled run
tries once. Correct them soon: whether brickfox locks an access after repeated failures is not documented.

### Prices and stock

- **Prices go to the lists the settings name**, one list a currency: brickfox's price to a regular list, its special price to
  a sale list, its recommended retail price to a recommended one. The task stops and says so when a list is missing or of
  another kind.
- A price without tax is left out of a list whose prices are with tax, and the other way round; so is a price of 0, and
  so are both of two prices in the same currency. Each is reported. Set in Productr whether a list includes tax: where neither
  the list nor brickfox says it, the price is taken and the log names the list.
- **A special price is set with its end and removed once brickfox no longer sends it.** Only prices written by a connected
  system are removed; one a person set there stays until brickfox has a special price for the variant. One that cannot be
  placed, for its tax, its period or an amount of 0, ends the one before.
- **Stock goes to the source whose key is brickfox's id of the warehouse**; case does not count, nor
  whether it is written with a space, `-` or `_`. A key starts with a letter in Productr: for the warehouse `7` name the source
  `brickfox-7`. The log names the warehouses without one. With a stock source in the settings, all warehouses are added up there instead.
- **Sell by this stock only while the orders go to brickfox.** Its quantity does not know them otherwise, and writes over what
  Productr took off for them. Productr also keeps an open order's units back until they are shipped; where brickfox takes them off
  as well, a little less is sold than there is until then.
- An end a person set on a regular or recommended price in Productr stays when brickfox changes the price: remove it there.
- **The last write counts**: a price or quantity a person set in Productr is overwritten with the next change in brickfox, or
  on Sunday.
- A price emptied in brickfox stays in Productr, and so does the stock of a warehouse brickfox no longer names for a variant:
  set it to 0 in brickfox before taking it away.
- Productr does not know stock that never runs out: such a variant is sold as far as its quantity goes. The log counts them.
- Prices from a larger quantity, minimum stock and delivery times are not brought.
- Prices and stock of variants Productr does not hold are left out and counted; they come once the variant is there.
- After a change of these settings, run `brickfox.sync-prices` once with `fullExport`. The full read of Sunday starts at 04:00
  UTC, unless a run is still going on then.
- With neither a price list nor a stock source named, and no source in Productr but `default`, the task does nothing.

### Orders

- **Checkoutr's orders go to brickfox once they are paid**, or authorised where the shop captures at shipment. An order is held in
  Checkoutr first, so the buyer can no longer cancel it, and acknowledged once brickfox has it. After a lost answer it is sent
  again, and brickfox counts it as a duplicate by its number.
- **Orders placed before the day in the settings are never sent.** Checkoutr marks them as done, and that cannot be undone. An
  order placed before and shipped by hand is not shipped twice that way.
- Order numbers must be new to the channel in brickfox: one it has already is taken for the same order and only reported.
- Amounts go with tax, after discounts, to the cent: units whose price does not divide become two positions. Units cancelled
  before the hand-over are left out.
- Payment and shipping method go with the code and the name they have in Checkoutr; of several shipments the first one's. brickfox
  support assigns them, or the hook below changes them.
- **An order that would be booked wrongly is not sent**, but reported and tried again at every run: an article that is not from
  brickfox, several tax rates on one line, a sum that does not add up, a part shipped already. To be done with one, enter it in brickfox by hand and run `hand-over-orders` once
  with `handledByHand`, order numbers with commas between them: Checkoutr no longer hands them over, and the log names numbers it did not find. Their shipment does not come back by itself then, and
  where the shop captures at shipment, a person captures the money in Checkoutr.
- **Known limit:** Productr hands out brickfox's ids of a product's first 20 variants only. An order of a later one is not sent.
- An order brickfox makes as faulty is acknowledged and reported: sending it again changes nothing, brickfox support clears it.
- **What brickfox shipped is reported to Checkoutr** with carrier and tracking number, a parcel at a time where brickfox says what
  is in it. A tracking number that comes after its lines were shipped is only reported, and so is a status without quantities.
- **A status counts only under the number its order was sent with.** An order copied in brickfox keeps the positions' ids of the first
  one; nothing is written for it, and it is reported, so that no buyer gets another one's tracking number.
- **Where Checkoutr knows none of the orders on a page, the run ends and the page is kept**: the token is of another environment or
  does not reach the market. Once the orders really are gone, run `sync-order-status` with `skipUnknown`.
- Where the shop captures at shipment, that report is what takes the buyer's money for the shipped units.
- **Units that came back are recorded as returned**; nothing is refunded.
- **A cancellation in brickfox is only reported.** Written to Checkoutr it would give the money back at once: refund the units
  there yourself.
- What became of each status is shown in brickfox's log of the order. The task's log names orders by their number, never a buyer.

```ts
// server/plugins/brickfox.ts
export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('brickfox:order', ({ order, brickfoxOrder }) => {
    if (order.paymentMethod?.method === 'card') brickfoxOrder.paymentMethod = 'creditcard';
  });
});
```

`order` is Checkoutr's, `brickfoxOrder` what is sent: change it in place, but leave `orderNumber` and the positions'
`externalId`, by which the status finds its way back. A mapping that throws keeps its order from being sent. It runs twice for an
order: once before the order is held in Checkoutr, so that a failure leaves the buyer free to cancel, and once on what is sent.

## What brickfox's API does that surprises

Its documentation: https://connect.bb2.brickfox.io/

- **Categories, brands, products and price-stock have to be read with `acknowledge=1`**. Without it a page counts as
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

`.npmrc` holds your token and is never committed. A change that users of the app notice comes with a changeset
(`pnpm changeset`).

MIT licensed.
