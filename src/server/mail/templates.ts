import { env } from '@/config/env';
import { formatDateTime, formatEuros } from '@/i18n/format';
import type { Lang } from '../ports/reservations';

/** Everything interpolated goes through `esc`. Links are built here, never taken from user input. */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface Body {
  subject: string;
  title: string;
  lines: string[];
  quote?: string;
  code?: string;
  button?: { label: string; url: string };
  after?: string;
}
function render(locale: Lang, b: Body): { subject: string; html: string; text: string } {
  const foot =
    locale === 'lv'
      ? `${env().ISSUER_NAME} · Jautājumu gadījumā: ${env().SUPPORT_URL}`
      : `${env().ISSUER_NAME} · Questions: ${env().SUPPORT_URL}`;
  const p = (t: string) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.5">${esc(t)}</p>`;
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="referrer" content="no-referrer"><title>${esc(b.subject)}</title></head>
<body style="margin:0;background:#f1f1ef;color:#15161a;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:28px 16px"><div style="background:#fff;border-radius:14px;padding:28px">
<div style="font-weight:800;letter-spacing:.04em;font-size:14px;margin-bottom:22px">PROBALLER ARENA</div>
<h1 style="font-size:24px;line-height:1.2;margin:0 0 16px">${esc(b.title)}</h1>
${b.lines.map(p).join('\n')}
${b.quote ? `<blockquote style="margin:0 0 18px;padding:12px 16px;border-left:4px solid #c8f902;background:#f7f9ee;white-space:pre-wrap;font-size:16px;line-height:1.5">${esc(b.quote)}</blockquote>` : ''}
${b.code ? `<p style="margin:0 0 18px;font-size:34px;font-weight:800;letter-spacing:.18em;font-family:ui-monospace,Menlo,monospace">${esc(b.code)}</p>` : ''}
${b.button ? `<p style="margin:22px 0"><a href="${esc(b.button.url)}" style="display:inline-block;background:#c8f902;color:#212121;text-decoration:none;font-weight:700;padding:14px 22px;border-radius:8px">${esc(b.button.label)}</a></p>` : ''}
${b.after ? p(b.after) : ''}
</div><p style="font-size:13px;color:#5c5e66;padding:0 8px">${esc(foot)}</p></div></body></html>`;
  const text = [
    b.title,
    '',
    ...b.lines,
    ...(b.quote ? ['', b.quote] : []),
    ...(b.code ? ['', b.code] : []),
    ...(b.button ? ['', `${b.button.label}: ${b.button.url}`] : []),
    ...(b.after ? ['', b.after] : []),
    '',
    foot,
  ].join('\n');
  return { subject: b.subject, html, text };
}
const L = <T>(l: Lang, lv: T, en: T): T => (l === 'lv' ? lv : en);
const url = (l: Lang, path: string) => `${env().APP_BASE_URL}/${l}${path}`;

export const loginCodeMail = (l: Lang, code: string) =>
  render(l, {
    subject: L(l, 'Jūsu pieteikšanās kods', 'Your sign-in code'),
    title: L(l, 'Pieteikšanās kods', 'Sign-in code'),
    lines: [
      L(l, 'Ievadiet šo kodu lapā. Tas derīgs 10 minūtes.', 'Enter this code on the page. It works for 10 minutes.'),
    ],
    code,
    after: L(l, 'Ja kodu nepieprasījāt, ignorējiet šo vēstuli.', 'If you did not ask for it, ignore this email.'),
  });
export const ownerCodeMail = (l: Lang, code: string) =>
  render(l, {
    subject: L(l, 'Apstipriniet kartes lietošanu', 'Confirm the use of your card'),
    title: L(l, 'Kods administratoram', 'Code for the reception desk'),
    lines: [
      L(
        l,
        'Nosauciet šo kodu administratoram tikai tad, ja pašlaik esat pie letes un vēlaties izmantot savu karti.',
        'Tell this code to the reception desk only if you are standing there now and want to use your card.',
      ),
    ],
    code,
    after: L(
      l,
      'Ja neesat pie letes, nevienam kodu neizpaudiet.',
      'If you are not at the desk, do not share it with anyone.',
    ),
  });

export const membershipMail = (
  l: Lang,
  kind: 'membership_ready' | 'replacement' | 'add_link',
  d: { cardId: string; product: string },
) => {
  const button = { label: L(l, 'Atvērt manu karti', 'Open my card'), url: url(l, `/cards/${d.cardId}`) };
  const signIn = L(
    l,
    'Piesakieties ar šo e-pasta adresi, un varēsiet pievienot karti telefona makam.',
    'Sign in with this email address to add the card to your phone wallet.',
  );
  if (kind === 'replacement')
    return render(l, {
      subject: L(l, 'Jūsu karte ir aizstāta', 'Your card has been replaced'),
      title: L(l, 'Vecā karte vairs nedarbojas', 'Your old card no longer works'),
      lines: [
        L(
          l,
          'Izsniedzām jaunu QR kodu. Atlikums, numurs un vēsture nav mainījušies. Veco karti telefonā varat izdzēst.',
          'We issued a new QR code. Your balance, number and history are unchanged. You can delete the old card from your phone.',
        ),
        signIn,
      ],
      button,
    });
  return render(l, {
    subject: L(l, `Jūsu karte ir gatava: ${d.product}`, `Your card is ready: ${d.product}`),
    title: L(l, 'Jūsu digitālā karte ir gatava', 'Your digital card is ready'),
    lines: [signIn],
    button,
  });
};

/** The token sits after "#", so it never reaches a server log, a proxy or a referrer header. */
export const giftMail = (
  l: Lang,
  d: { sender: string | null; message: string | null; amountCents: number; token: string; days: number },
) =>
  render(l, {
    subject: L(l, 'Jums ir ProBaller Arena dāvanu karte', 'You have a ProBaller Arena gift card'),
    title: d.sender
      ? L(
          l,
          `${d.sender} jums dāvina ${formatEuros(d.amountCents, l)}`,
          `${d.sender} sent you ${formatEuros(d.amountCents, l)}`,
        )
      : L(l, `Jums dāvina ${formatEuros(d.amountCents, l)}`, `You received ${formatEuros(d.amountCents, l)}`),
    lines: [
      L(
        l,
        'Dāvanu karte derīga laukumu nomai ProBaller Arena.',
        'Use the gift card for court time at ProBaller Arena.',
      ),
    ],
    quote: d.message ?? undefined,
    button: { label: L(l, 'Saņemt dāvanu', 'Open my gift'), url: `${url(l, '/gifts/claim')}#${d.token}` },
    after: L(
      l,
      `Saite darbojas ${d.days} dienas. Ja tā beidzas, dāvana nepazūd: lapā varēsiet pieprasīt jaunu.`,
      `The link works for ${d.days} days. If it expires, the gift is not lost: the page lets you ask for a new link.`,
    ),
  });

export const receiptMail = (
  l: Lang,
  d: { orderId: string; number: string; amountCents: number; recipient: string; deliverAt: Date | null },
) =>
  render(l, {
    subject: L(l, 'Dāvanu kartes pirkuma apstiprinājums', 'Your gift card receipt'),
    title: L(l, 'Paldies par pirkumu', 'Thank you for your purchase'),
    lines: [
      L(
        l,
        `Dāvanu karte ${d.number}: ${formatEuros(d.amountCents, l)}.`,
        `Gift card ${d.number}: ${formatEuros(d.amountCents, l)}.`,
      ),
      d.deliverAt
        ? L(
            l,
            `Saņēmējs ${d.recipient} e-pastu saņems ${formatDateTime(d.deliverAt, l)} (Rīgas laiks).`,
            `${d.recipient} will get the email on ${formatDateTime(d.deliverAt, l)} (Riga time).`,
          )
        : L(
            l,
            `Dāvanu nosūtām atsevišķā e-pastā. Saņēmējs: ${d.recipient}.`,
            `The gift goes out in a separate email to ${d.recipient}.`,
          ),
    ],
    button: { label: L(l, 'Skatīt pasūtījumu', 'View the order'), url: url(l, `/gifts/orders/${d.orderId}`) },
    after: L(
      l,
      'Šajā vēstulē nav dāvanas koda. To saņem tikai dāvanas saņēmējs.',
      'This email does not contain the gift code. Only the recipient gets it.',
    ),
  });
