# Sheetkeep

A personal password vault that lives in a Google Sheet you own. The Chrome
extension encrypts every entry on your device with a single passphrase before
writing it to the sheet, so Google only ever stores ciphertext, salts and
parameters.

There is no backend, no telemetry, no subscription and no hosted service.

## Features

- Encrypted vault stored in your own Google Sheet
- Add, search, edit and delete entries
- Password generator
- Reveal and copy with an automatic clipboard clear
- Encrypted backup export and import
- Offline read cache and queued writes
- Lock on popup close, idle timeout and failed-attempt lockout

## Requirements

- Node.js 20.19+ or 22.12+ (Node 22 recommended)
- Google Chrome desktop
- A Google account and a Google Cloud project you control

## Install

### 1. Install dependencies and make a placeholder build

```bash
npm install
npm run build:id
```

`build:id` produces `apps/extension/dist` with a placeholder OAuth client id.
It only exists so Chrome can assign the extension an id; Google sign-in will not
work until you finish the next steps.

### 2. Load the extension and copy its id

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select `apps/extension/dist`.
4. Copy the extension's 32-character ID.

Keep the repository in a fixed directory. Chrome derives the ID from the
absolute install path, so moving the folder changes the ID and breaks the OAuth
client.

### 3. Create a Google OAuth client

1. Create or select a project at <https://console.cloud.google.com/>.
2. Enable **Google Sheets API** under *APIs & Services → Library*.
3. Configure the OAuth consent screen under *APIs & Services → OAuth consent
   screen*:
   - **External** for a normal Google account, then add yourself under
     **Test users**; or **Internal** for a Workspace organization.
   - Add the app name, support email and developer email.
4. Go to *APIs & Services → Credentials → Create credentials → OAuth client ID*.
5. Choose application type **Chrome Extension**.
6. Paste the extension ID from step 2 into the Item ID field.
7. Copy the generated client id.

### 4. Configure and build

Copy `config/credentials.example.json` to `config/credentials.json` and set
`clientId` to the value from the OAuth client page:

```json
{
  "clientId": "YOUR_CLIENT_ID.apps.googleusercontent.com"
}
```

Then build the extension:

```bash
npm run build
```

Go back to `chrome://extensions`, press **Reload** on Sheetkeep, and open the
popup.

`config/credentials.json` is git-ignored. `npm run build` fails if it is missing
or still contains a placeholder.

### 5. First setup

1. Click **Connect Google account** and approve the consent screen.
2. Give the spreadsheet a name.
3. Choose a passphrase of at least 12 characters and confirm it.
4. Read and accept the no-recovery acknowledgement.
5. Press **Create vault**.

Sheetkeep creates the spreadsheet, the `vault` and `meta` tabs, the header row
and the first encryption key. Keep the sheet private.

> **There is no password recovery.** If you forget the passphrase, the vault
> cannot be decrypted. Export an encrypted backup from Settings and keep it
> somewhere safe.

### Testing-mode consent expiry

An External consent screen left in **Testing** issues authorizations that expire
after about seven days. Publish the consent screen to **In production** to
remove that limitation. A personal install can stay in Testing if weekly
re-consent is acceptable.

## Use

| Action | Where |
|---|---|
| Add | **Add entry** on the vault list |
| Search | Search box; matches site, email, username and comment |
| View / reveal / copy | Click a row; **Reveal** and **Copy** |
| Edit / delete | Entry detail → **Edit**, or **Delete entry** |
| Generate | **Generator** in the header, or **Generate** inside the entry form |
| Refresh | **Refresh** beside the sync time |
| Settings | **Settings** in the header |
| Lock | **Lock** in the header, idle timeout, or closing the popup |

Copy shows a visible countdown. The default is 20 seconds; Settings offers 10, 20
or 30 seconds. If the clipboard cannot be cleared, the notice says so.

### Offline and sync

On unlock, Sheetkeep reads the `meta` and `vault` tabs. If the read fails and a
cached copy exists, the vault opens from the cache and is marked offline. Writes
are encrypted immediately and held in a local ciphertext queue until the
connection returns.

If another device changed a row, Sheetkeep refuses the write and offers
**Overwrite the sheet row** or **Use the sheet version**. It never silently
overwrites a newer version.

### Backups and passphrase changes

- **Export backup** downloads a JSON file containing ciphertext only.
- **Import backup** shows a preview, then offers **Merge** or **Replace**.
- **Change passphrase** re-encrypts every row with a new key. Take an encrypted
  export before changing it.

### Disconnect

**Settings → Disconnect this sheet** removes the local configuration and cached
ciphertext. The Google Sheet is left untouched.

## Development

| Command | Purpose |
|---|---|
| `npm run build` | Production extension build with the real client id |
| `npm run build:id` | Placeholder build for discovering the extension id |
| `npm run dev` | Vite dev server for the popup UI |
| `npm test` | Unit tests |
| `npm run typecheck` | TypeScript and Vue SFC typecheck |
| `npm run lint` | ESLint |
| `npm run scan:secrets` | Repository secret scan |
| `npm run vectors` | Regenerate the canonical crypto test vectors |

`npm run dev` serves the popup as a normal page. Chrome APIs only exist inside
the loaded extension, so use the built unpacked extension for real flows.

## Security and privacy

- **One secret: the vault passphrase.** It is stretched with
  PBKDF2-HMAC-SHA256 at 600,000 iterations into an AES-256-GCM key. The key
  exists only in the popup's memory and is never written to storage, a file or a
  log.
- **The sheet is untrusted storage.** Every row is encrypted with a fresh 12-byte
  IV. The row id, version and schema version are authenticated as additional
  data, so ciphertext cannot be moved to another row or rolled back without
  decryption failing.
- **No plaintext or key material is stored locally.** `chrome.storage.local`
  holds configuration, ciphertext rows, salts, parameters, settings, the pending
  ciphertext queue and the lockout counter.
- **Narrow permissions.** The extension requests `drive.file` (only files it
  creates), `identity`, `identity.email` and `storage`. The only network calls
  are to `https://sheets.googleapis.com/*` and Google's OAuth endpoints.
- **No background page or content script.** Closing the popup destroys the key.

### Known limits

- The clipboard timer runs inside the popup. If the popup closes before the
  countdown ends, the clear may not run.
- Google Sheets version history may keep old ciphertext after a delete. It is
  harmless without the passphrase, but keep the sheet private.
- A compromised browser profile, a keylogger or a modified build is outside the
  threat model.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `OAuth2 not granted or revoked` | The client id or extension ID changed, or Testing-mode consent expired. Reload with the right client and consent again. |
| `bad client id` at sign-in | The OAuth client is not type **Chrome Extension**, or its Item ID does not match the loaded extension. |
| 403 on the sheet | Wrong Google account, the sheet is not accessible, or the client is in another Cloud project. |
| 404 on the sheet | The sheet was deleted, or the id is wrong. |
| Extension id changed after moving the folder | Unpacked ids depend on the absolute path. Put the repository back, or create a new OAuth client. |
| Locked out | Wait for the countdown. The counter persists in `chrome.storage.local`. |
| Can't clear the clipboard | The popup lost focus or closed. Copy something else to replace the secret. |

## License

[MIT](LICENSE)
