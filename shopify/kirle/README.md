# KIRLE Credo integration

This directory mirrors the Shopify files that connect the existing product and cart payment modals to the isolated KIRLE Credo API routes.

## Server configuration

Set these values only in the deployment environment. Never commit real credentials.

- `CREDO_KIRLE_CLIENT_CREDENTIALS` — the bank-provided `clientId:clientSecret` value.
- `CREDO_KIRLE_INSTALLMENT_SHOP_ID` — standard installment shop ID.
- `CREDO_KIRLE_DAKAVI_SHOP_ID` — Da-Ka-Vi shop ID.
- `CREDO_KIRLE_API_BASE` — production or sandbox base URL supplied by Credo.
- `KIRLE_STOREFRONT_URL=https://kirle.ge` — source used to verify live Shopify variant prices.

The server exposes:

- `POST /api/kirle/credo/start`
- `POST /api/kirle/credo/confirm`

Redirects are accepted only when Credo returns an HTTPS URL on `credo.ge` or one of its subdomains.

## Shopify deployment

Upload the mirrored files to the `KIRLE · Missoma × PDPAOLA Draft` theme only after the backend routes are deployed and the environment variables are configured. The modal sends a verified product/variant reference, selects the correct shop ID for standard installment or Da-Ka-Vi, handles OTP, and follows only the bank-returned redirect.

