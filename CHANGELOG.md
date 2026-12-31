# @laioutr/app-brickfox

## 0.1.2

### Patch Changes

- c0b43c3: Take the numbers of orders entered in brickfox by hand as one text with commas instead of a list, so an oversized list can no longer use up a task's memory. A run started with a list is refused now.
- b55a6af: Drop the note that the Test fails for some passwords: the Cockpit sends every password as it is typed now.

## 0.1.1

### Patch Changes

- d64fb37: Name every setting that does not fit Productr when the connection is checked, and let the scheduled tasks wait without failing while nothing of the access is filled in.

## 0.1.0

### Minor Changes

- 0e41e02: Take brickfox's categories over into Productr every hour, below one category of their own.
- 0b3bc65: Check the connection to brickfox and Productr with a task, and set up both in the Cockpit.
- c85f585: Hand Checkoutr's paid orders over to brickfox and take its shipments and returns over into Checkoutr, every 5 minutes.
- 51c00a0: Take brickfox's prices, special prices, recommended prices and stock over into Productr every 5 minutes.
- a0b2b2c: Tell brickfox what became of each product and variant: taken over, refused with a code that stays the same, or switched off.
- 0a633ce: Take brickfox's products and variants over into Productr every 15 minutes, with a hook for a project's own mapping.
