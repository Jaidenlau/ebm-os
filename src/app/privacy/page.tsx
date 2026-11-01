export const metadata = { title: "Privacy Policy - EBM OS" };

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-12 text-neutral-800 leading-relaxed">
      <h1 className="text-2xl font-semibold mb-1">Privacy Policy</h1>
      <p className="text-sm text-neutral-500 mb-8">EBM OS, operated by Autoploy Technologies Limited. Last updated 1 November 2026.</p>

      <h2 className="font-semibold mt-6 mb-2">What this app is</h2>
      <p>EBM OS is a private operations tool built by Autoploy for Earl Bamber Motorsport (EBM). It is used only by EBM and people EBM authorises. It is not offered to the public.</p>

      <h2 className="font-semibold mt-6 mb-2">What data it accesses</h2>
      <p>With the account owner&apos;s permission, the app reads Gmail messages and attachments, reads and writes Google Calendar events, reads and writes Google Tasks, and reads Google Drive files. It also reads accounting data from Xero and operational data from HH Data Management, where the account owner has connected them.</p>

      <h2 className="font-semibold mt-6 mb-2">How the data is used</h2>
      <p>Data is used solely to provide the service to EBM: finding dates, deadlines and travel in email and documents, creating calendar entries and tasks the user confirms, and showing EBM&apos;s own operational and financial information in one place. Data is processed by Autoploy&apos;s hosting provider (Railway) and by Anthropic&apos;s API for text extraction. It is not sold, shared with advertisers, or used to train AI models.</p>

      <h2 className="font-semibold mt-6 mb-2">Storage and security</h2>
      <p>Access tokens are stored encrypted. Extracted items and short source quotes are stored in a database hosted by Railway. Only authorised EBM users and Autoploy engineers maintaining the system can access it.</p>

      <h2 className="font-semibold mt-6 mb-2">Google API Services</h2>
      <p>EBM OS&apos;s use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.</p>

      <h2 className="font-semibold mt-6 mb-2">Revoking access and deletion</h2>
      <p>The account owner can revoke the app&apos;s access at any time at myaccount.google.com/permissions. On request, Autoploy deletes all stored data for the account.</p>

      <h2 className="font-semibold mt-6 mb-2">Contact</h2>
      <p>Autoploy Technologies Limited, Compass Offices, Lee Garden Two, 28 Yun Ping Road, Causeway Bay, Hong Kong. Email: jaiden@autoploy.us</p>
    </main>
  );
}
