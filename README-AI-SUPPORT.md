# KI-Support für die Moderne Online-Apotheke

Der Support enthält einen Chat für frei formulierte Fragen. Er nutzt das lokale Sprachmodell Qwen2.5-1.5B-Instruct und berücksichtigt die letzten Gesprächsschritte. Kunden können eine eigene Bestellung auswählen. Ihr aktueller Status stammt aus der Datenbank und steht im Chat separat als bestätigte Information. Leitung und aktivierte Vertretung können den Chat zu offenen Vorgängen und nächsten Schritten befragen. Bei einem Ticket kann das Modell einen Entwurf aus dem Anliegen erstellen, den das Team prüft und freigibt.

## Android und Windows starten

1. Entpacke das Paket auf einem Windows-PC mit Node.js 24 oder neuer.
2. Starte für Android `START-PHONE-AI.cmd` oder für den Browser am PC `START-AI.cmd`. Beim ersten Start werden etwa 1,15 GB für das Modell und die Laufzeit heruntergeladen. Die Startdateien laden die Dateien in `ai-runtime/` und prüfen ihre SHA-256-Prüfsummen. Sobald „Local AI model ready“ erscheint, kannst du die Adresse öffnen.
3. Für Android bleiben PC und Telefon im selben lokalen Netzwerk. Öffne die bereits installierte App und gib die Adresse aus der Startkonsole ein. Die mitgelieferte APK ist für eine Erstinstallation gedacht.
4. Melde dich mit einem Demokonto an. **الدعم** öffnet den Supportchat. Du kannst auf Deutsch, Arabisch oder Englisch schreiben.

Das Sprachmodell läuft auf dem PC. Nach dem Download benötigt die lokale Inferenz kein Internet und keinen API-Schlüssel. Der Computer muss während der Nutzung erreichbar bleiben. Das Modell erhält nur den ausgewählten Bestellstatus als Bestellkontext und hat keinen direkten Zugriff auf die Datenbank. Medizinische Fragen sind zur Weiterleitung an das Apothekenteam vorgesehen. Antworten und Empfehlungen lösen keine Änderungen an Bestellungen aus.

## Bestehende Daten behalten

Beende den alten Server. Setze beim Start der neuen Version `PHARMACY_DATA` auf das bisherige Datenverzeichnis. Alternativ kannst du den bisherigen Datenordner komplett sichern und bei gestoppten Servern in die neue Installation übernehmen. In der Lieferung liegt eine frische Beispieldatenbank.

## Modell und Laufzeit

Das Beispiel startet eine CPU-Version von llama.cpp für Windows x64. Für eine manuell betriebene llama.cpp-Laufzeit erwartet der Apothekenserver eine lokale Verbindung an `127.0.0.1:8087`. Über `PHARMACY_AI_PORT` kannst du den Port ändern. Über `PHARMACY_AI_MODEL` lässt sich ein anderer Modell-Alias einstellen. Das Beispiel verwendet standardmäßig den Alias `pharmacy-support`. Die Startdatei nutzt den Ordner `ai-runtime/`, der sich mit `PHARMACY_AI_HOME` umstellen lässt.

[Qwen-Modellkarte](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF) · [llama.cpp vordefinierte Laufzeit](https://github.com/ggml-org/llama.cpp/releases/tag/b7581)
