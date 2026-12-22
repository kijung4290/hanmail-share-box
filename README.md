# Iljallab Post Office

**English** · [한국어](README.ko.md)

A Windows app that keeps your office correspondence on your own PC. It fetches email and attachments, previews documents, records incoming and outgoing letters, and creates share links that work while your PC is on.

## Install

1. Open the [latest release](https://github.com/kijung4290/hanmail-share-box/releases/latest).
2. Download **`IljallabPostOffice-EN-Setup-<version>.exe`** and run it.

The file without `-EN-` in its name is the Korean edition. The two editions use separate data folders and ports, so you can install both on one PC.

The installer is not code-signed, so Windows may show a SmartScreen warning.

## What it does

- **Fetch email over IMAP.** The message and its attachments are saved together, and duplicates are skipped.
- **Add local files.** Drop in HWP, HWPX, DOCX, XLSX, PPTX, PDF, image or EML files without connecting an account.
- **Preview documents.** Files are converted on your PC and are not sent to a cloud conversion service.
- **Sort automatically.** Rules use keywords, sender domains and file types, and you can edit them.
- **Keep registers.** Incoming and outgoing letters are numbered automatically and can be exported as CSV.
- **Share by link.** Choose what to include, set an expiry date and password, or make a link view-only.
- **Approve documents.** Team leads and managers can sign in to a portal and approve in order.

## Connect your email

You can skip this and start with a saved `.eml` file.

1. Make sure your mail account allows IMAP access.
2. Turn on 2-step verification and create an **app password**. Your regular password won't work with most providers.
3. In the app, open **Settings → Email account**, enter your address and app password, and click **Test connection**.

The default server is `imap.gmail.com` on port 993. For another provider, enter its IMAP server. For Daum or Hanmail, use `imap.daum.net`.

## Share outside your PC

Sharing uses [Tailscale](https://tailscale.com). Install it, sign in, then choose a mode in **Settings → Tailscale sharing**.

| Mode | Who can open links |
|---|---|
| Local only | This PC |
| Tailnet only (Serve) | Devices in your Tailscale account |
| Public (Funnel) | Anyone with the link |

Sharing is off until you turn it on. After that, the app reconnects in the same mode each time it starts. The admin screen stays blocked from outside in every mode.

Links work only while the PC is on, awake and running the app. Closing the window keeps the app in the system tray; right-click the tray icon and choose **Quit** to stop it.

## Your data

Mail, attachments, settings and registers are stored in `%APPDATA%\IljallabPostOfficeEN\data`. Updates and reinstalls keep this folder. It contains private mail, so don't share it. Your mail app password is encrypted with your Windows account; if you move the folder to another PC, enter the password again.

When a shared document contains personal information, set a password and a short expiry, and make the link view-only.

## Updates

The app checks for a new version at startup and every four hours. It downloads updates automatically and installs them when you quit.

## Development

Both editions are built from the same source. The Korean source is translated with `locales/en.json` at build time, and the build fails if any text is missing a translation.

```powershell
npm ci
npm run electron:start:en   # run the English edition
npm run build:win:en        # build its installer in release/en
npm test
```
