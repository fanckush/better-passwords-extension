# Plaid Link frames

Recorded from Plaid's sandbox (Link 2.0.3236, December 2026) for `src/bank-connections/services/plaid.ts`: the frame's body at each step, with scripts, styles, classes and SVG paths removed, and logos replaced by `data:,`.

- `en-*`: US, English. The popular-bank grid, search results for "PayPal", First Platypus Bank's group of banks, and its sign-in.
- `de-*`: Germany, German. The bank grid, search results for "Platypus", the IBAN step, and Platypus Embedded SCA Bank's sign-in.

To record them again, open Link in the sandbox (a link token from `/link/token/create` with your sandbox keys), walk to each step, and save `document.body.innerHTML` the same way.
