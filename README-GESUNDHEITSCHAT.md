# Gesundheitschat für die Moderne Online-Apotheke

Im Bereich **الدعم** kannst du frei nach häufigen Beschwerden fragen. Der Chat zeigt allgemeine Hinweise in Deutsch, Arabisch oder Englisch, dazu Warnzeichen und Links zu den verwendeten Gesundheitsquellen. Die geprüften Einträge umfassen unter anderem Erkältung und Halsschmerzen, Kopfschmerzen, Durchfall und Erbrechen, Fieber, Bauchschmerzen, Sodbrennen, Verstopfung, Typ-2-Diabetes und Bluthochdruck.

Das lokale Sprachmodell hilft, die Frage und Rückfragen passenden Einträgen zuzuordnen. Gesundheitsinformationen stammen aus den hinterlegten Texten. Bei erkannten akuten Warnzeichen erscheint sofort ein Hinweis auf den örtlichen Notruf. Fragen zur persönlichen Medikamentenwahl oder Dosierung können an das Apothekenteam weitergeleitet werden. Die App bietet außerdem weiterhin den Supportchat für Bestellungen und Bedienung.

## Starten

- Entpacke das ZIP. Für Android starte am Windows-PC `START-PHONE-AI.cmd`, für den Browser `START-AI.cmd`. Node.js 24 oder neuer wird benötigt.
- Die Startdatei nutzt eine bereits laufende lokale KI oder das bisherige Verzeichnis `ai-runtime/`. Wenn du das Paket in einen neuen Ordner entpackst, kannst du `PHARMACY_AI_HOME` auf den bisherigen Modellordner setzen. Wenn keine Dateien verfügbar sind, lädt die Startdatei etwa 1,15 GB herunter.
- Verbinde die bisherige Android-App mit der Adresse aus der Startkonsole. Die aktualisierte APK 1.1 öffnet die verlinkten Gesundheitsquellen zusätzlich direkt im Standardbrowser.
- Falls vorhandene Bestellungen, Konten und Tickets erhalten bleiben sollen, beende den alten Server und verwende beim Start das bisherige Datenverzeichnis über `PHARMACY_DATA`. Alternativ kannst du den bisherigen Datenordner bei gestopptem Server vollständig in die neue Installation übernehmen.

Das Modell läuft auf deinem PC. Die Quellenseiten öffnen sich als öffentliche Webseiten. Beim Abruf einer Quelle wird kein Chattext an die betreffende Webseite übergeben. Die mitgelieferte Datenbank enthält Beispieldaten für eine lokale Demo.

## Quellen

- [gesund.bund.de](https://gesund.bund.de/)
- [NHS Health A to Z](https://www.nhs.uk/health-a-to-z/)
- [MedlinePlus Health Topics](https://medlineplus.gov/healthtopics.html)
