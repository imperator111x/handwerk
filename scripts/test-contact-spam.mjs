import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.(?:ts|js|mjs|json)$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const spam = await import("../src/lib/contact-spam.ts");

// Legitim
assert.equal(
  spam.isContactSpam({
    name: "Erika",
    email: "erika@example.com",
    topic: "reparatur",
    message: "Rollladen klemmt seit gestern.",
  }),
  false,
);
assert.equal(
  spam.isContactSpam({
    name: "Anna",
    email: "anna@hof.de",
    topic: "wartung",
    message: "Können Sie die Heizung prüfen und ein Angebot schicken?",
  }),
  false,
);

// Alt bekannte Muster
assert.equal(spam.isContactSpam("Max", "sonstiges", "Sie haben 500 € gewonnen!"), true);
assert.equal(
  spam.isContactSpam("Max", "sonstiges", "Bitte um eine Spende für unser Projekt."),
  true,
);
assert.equal(spam.isContactSpam("Gewinnspiel Bot", "sonstiges", "Hallo"), true);
assert.equal(
  spam.contactSpamReason("", "", "Herzlichen Glückwunsch, Sie haben gewonnen"),
  "gewonnen",
);

// Live-Spam: Prime-Phishing
assert.equal(
  spam.isContactSpam({
    name: "PrimeVideo.com",
    email: "lance-osier.39@guselux.de",
    subject: "Ihre Prime-Vorteile",
    message:
      "Ihre Prime-Vorteile bleiben voll aktiv. Testphase beendet. Tarif 112,50 € alle 6 Monate. Zahlungsmethoden verwalten.",
  }),
  true,
);

// Live-Spam: Kredit
assert.equal(
  spam.isContactSpam({
    name: "Fajar Fadilah",
    email: "apple.dsi@digitalsiber.id",
    message:
      "Sind Sie auf der Suche nach einem seriösen Kredit? Wir bieten Kredite zu einem Zinssatz von 2 % an.",
  }),
  true,
);

// Live-Spam: Amazon SES Bulk (Apex + Region)
assert.equal(
  spam.isContactSpam({
    name: "David Blum",
    email: "010001a16eaeeecc-6adddfb9-d919-4b35-a2df-9db72cf7351f-000000@amazonses.com",
    message: "Sehr geehrte Damen und Herren, im Anhang unsere verfügbaren Positionen. Abmelden",
  }),
  true,
);
assert.equal(
  spam.contactSpamReason({
    name: "W. Rohe",
    email: "010101a20b19a894-f72301be-1f21-4880-8869-2e401e0459b6-000000@us-west-2.amazonses.com",
    message: "Entdecken Sie unsere attraktiven Angebote für Gebrauchtwagen",
  }),
  "amazonses",
);

// Marken-Imitation
assert.equal(
  spam.isContactSpam({
    name: "PayPal Sicherheit",
    email: "security@evil-host.xyz",
    message: "Bitte Konto verifizieren.",
  }),
  true,
);

// Live-Spam: Volksbank-Phishing
assert.equal(
  spam.isContactSpam({
    name: "Volksbank und Raiffeisenbank",
    email: "harbor@dortmandin.com",
    message:
      "Bitte loggen Sie sich in Ihr Online-Banking ein, um die erforderlichen Updates vorzunehmen. Anti-Phishing-Programm. Jetzt reaktivieren.",
  }),
  true,
);
assert.equal(
  spam.contactSpamReason({
    name: "Volksbank und Raiffeisenbank",
    email: "harbor@dortmandin.com",
    message: "Hallo",
  }),
  "brand-volksbank",
);

// Live-Spam: SOS donation scam + short junk
assert.equal(
  spam.isContactSpam({
    name: "SOS-Children's Village",
    email: "administrator@labliss.me",
    message:
      "Greetings and congratulation. you have been awarded a donation sum of ( 3 Million Euro ) as a Humanitarian Community Donation. SOS Children's Village.",
  }),
  true,
);
assert.equal(
  spam.isContactSpam({
    name: "Ellena",
    email: "athu7431@gmail.com",
    message: "Schreiben Sie das bitte für mich auf",
  }),
  true,
);
assert.equal(
  spam.isContactSpam({
    name: "Kunde",
    email: "kunde@gmail.com",
    message: "Heizung defekt, bitte Termin.",
  }),
  false,
);

// Disposable-Blacklist (Community-Liste + Extra-Block)
assert.equal(
  await spam.isContactSpamAsync({
    name: "Temp",
    email: "x@0-mail.com",
    message: "Hallo, ich brauche einen Hausmeistertermin bitte.",
  }),
  true,
);
assert.equal(
  await spam.contactSpamReasonAsync({
    name: "Temp",
    email: "x@0-mail.com",
    message: "Hallo, ich brauche einen Hausmeistertermin bitte.",
  }),
  "disposable-domain",
);
assert.equal(
  await spam.isContactSpamAsync({
    name: "Scam",
    email: "a@labliss.me",
    message: "Hallo Termin bitte Hausmeister",
  }),
  true,
);

// Live-Spam: DRV Renteninformation-Phishing
assert.equal(
  spam.isContactSpam({
    name: "Deutsche Rentenversicherung (Versand)",
    email: "mirage-ocelot.61@hanfangsz.com",
    message:
      "Renteninformation 2026. Verifizierung Ihrer Postadresse. Versandpauschale 0,90 €. Versicherungsnummer und Zahlungsmittel bereit.",
  }),
  true,
);

// Nur .de / .com erlauben
assert.equal(
  spam.contactSpamReason({
    name: "Kunde",
    email: "info@firma.net",
    message: "Heizung defekt, bitte Termin und Angebot.",
  }),
  "tld-not-allowed",
);
assert.equal(
  spam.contactSpamReason({
    name: "INFO",
    email: "yamazaki@rokko.or.jp",
    message: "HermesSendungsinformation Guten Tag Zustellung",
  }),
  "tld-not-allowed",
);
assert.equal(
  spam.isContactSpam({
    name: "Erika",
    email: "erika@kunde.de",
    message: "Rollladen klemmt, bitte Termin.",
  }),
  false,
);

// Hermes / Fahrzeug
assert.equal(
  spam.contactSpamReason({
    name: "INFO",
    email: "shop@example.com",
    message: "HermesSendungsinformation Guten Tag, bei der Zustellung gab es ein Problem.",
  }),
  "hermes-sendung",
);

// Newsletter / Massenmail die als Anfrage landeten
assert.equal(
  spam.contactSpamReason({
    name: "andre",
    email: "andre@bike-farm.de",
    message: "So, Freunde des guten Geschmacks, es ist wieder soweit: Unser Christmas Day steht vor der Tür.",
  }),
  "newsletter-gastro",
);
assert.equal(
  spam.contactSpamReason({
    name: "danijela",
    email: "danijela@katavic-baudekoration.de",
    message: "Sehr geehrte Empfängerin, sehr geehrter Empfänger, wir freuen uns, Ihnen mitteilen zu können, dass Ihr Gewinn bereitsteht.",
  }),
  "mass-mail-mitteilen",
);

// Live 2026-12: Hanseatic / Mailbox / Brevo-Gastro
assert.equal(
  spam.contactSpamReason({
    name: "Hanseatic BANK",
    email: "leonshuane@gmx.de",
    message: "Bitte kurz bestätigen.",
  }),
  "brand-hanseatic",
);
assert.equal(
  spam.contactSpamReason({
    name: "HANSEATIC",
    email: "kundenservice@hanseatic.de",
    message: "Sicherheitsupdate noch nicht abgeschlossen — Ihr Konto wird bald eingeschränkt. Sicherheitscenter.",
  }),
  "sicherheitscenter-bank",
);
assert.equal(
  spam.contactSpamReason({
    name: "zeus-service.de",
    email: "moonrcjl@premium296.web-hosting.com",
    message: "Ihr E-Mail-Konto Ihr Postfach doris.michalowski@zeus-service.de war länger inaktiv — eine kurze Anmeldung genügt.",
  }),
  "web-hosting-shared",
);
assert.equal(
  spam.contactSpamReason({
    name: "GGM Gastro",
    email: "bounces-qoitu-info=ggm-gasto.com@hw.d.sender-sib.com",
    message: "Weihnachts-Aktion: bis zu 40 % auf ausgewählte Profi-Geräte der Großküchentechnik",
  }),
  "brevo-sib",
);

// Live 2026-12-12: TARGO/Doctolib/UN/IONOS/Autoankauf/Newsletter
assert.equal(
  spam.contactSpamReason({
    name: "TARGOBANK",
    email: "targo@999fck.com",
    message: "WICHTIGE MITTEILUNG: BESTÄTIGEN SIE IHRE EASYTAN-DATEN",
  }),
  "known-bad-host",
);
assert.equal(
  spam.contactSpamReason({
    name: "Doctolib_Vorteile",
    email: "doctolib@evil.com",
    message: "Ihr Erste-Hilfe-Set von Doctolib ist für Sie reserviert!",
  }),
  "doctolib-phishing",
);
assert.equal(
  spam.contactSpamReason({
    name: "РауРаІ",
    email: "contactus14348@safe.com",
    message: "РауРаІ – Sicherheitsmitteilung Bitte Konto verifizieren.",
  }),
  "paypal-phishing",
);
assert.equal(
  spam.contactSpamReason({
    name: "UNATED NATIONS",
    email: "service@ok.com",
    message: "Wir wurden von der Entschädigungskommission der Vereinten Nationen (UNCC) autorisiert.",
  }),
  "un-compensation",
);
assert.equal(
  spam.contactSpamReason({
    name: "lars.nadermann",
    email: "lars.nadermann@zeus-service.de",
    message: "IONOS. Empfang eingeschränkt. Ihr E-Mail-Empfang ist eingeschränkt.",
  }),
  "own-domain-sender",
);
assert.equal(
  spam.contactSpamReason({
    name: "KI Autoexport",
    email: "ankauf@auto.de",
    message: "wir kaufen kurzfristig Pkw, Transporter und Lkw aller Art",
  }),
  "autoankauf-bulk",
);
assert.equal(
  spam.contactSpamReason({
    name: "MITSUBISHI MOTORS News",
    email: "msprvs1=20805x55ccuzv=bounces-21884-2@bounce.mail.mehrwertnews.de",
    message: "Probleme mit der Darstellung? Klicken Sie hier",
  }),
  "newsletter-bounce-mail",
);

console.log("contact-spam checks ok");
