# 🏓 TT Speed – tafeltennis snelheidsmeter

Een web-app die met de camera van je telefoon (of een opgenomen video) de **balsnelheid** van je tafeltennisslagen meet in km/u.
Werkt in de browser, zonder installatie. Je kunt hem ook als app op je beginscherm zetten (PWA).

**Live:** https://djangostoutenburg.github.io/Tabletennis/ (zodra GitHub Pages aan staat, zie *Online zetten*)

## Hoe gebruik je het?

Geen tafel bij de hand? Tik op **Demo**: een gesimuleerde bal laat zien hoe de meting werkt.


1. **Camera neerzetten** – zet je telefoon op een statief **aan de zijkant van de tafel**, ter hoogte van het net, zodat je de hele tafel in beeld hebt. Liggend (landscape) werkt het best.
2. **Camera starten** of **Video openen** (bijv. een slow-motion opname).
3. **Kalibreren** – tik op twee punten met een bekende afstand. Standaard: de twee uiteinden van de tafel (274 cm). Pas de afstand aan bij *Instellingen* als je iets anders gebruikt (bijv. de breedte: 152,5 cm).
4. Tik op **Meten** en speel!

De app toont de actuele snelheid, de piek per slag, je hoogste en gemiddelde snelheid en het aantal slagen. Een slag eindigt als de bal van richting wisselt of uit beeld gaat. Sessies worden lokaal op je toestel bewaard.

## Tips voor een goede meting

- **Oranje bal** op een donkere/blauwe achtergrond werkt het best. Een witte bal kan ook (kies *Wit* bij Balkleur), maar dan geven witte muren/kleding sneller fouten.
- **Meer fps = betere meting.** Bij 30 fps beweegt een bal van 60 km/u ruim 50 cm per frame. Neem harde slagen op als **slow-motion video** (120/240 fps) en open die via *Video openen*. Zet dan de *Slow-motion factor* (bijv. 8 voor 240 fps die op 30 fps afspeelt).
- Zet *Afspeelsnelheid* op 0,25× bij video's, zodat elk frame verwerkt wordt.
- Goed licht helpt: minder bewegingsonscherpte.
- Gebruik *Detectie tonen (debug)* om te zien wat de app als bal herkent. Ziet hij te veel? Verlaag de *Gevoeligheid*.

## Hoe werkt het?

- Elk frame wordt verkleind naar 320 px breed.
- Pixels die **balkleurig** zijn én **bewogen** hebben ten opzichte van het vorige frame vormen een masker.
- Daarin worden "blobs" gezocht. De blob die het dichtst bij de voorspelde positie ligt (op basis van de vorige snelheid), is de bal.
- Afstand tussen frames × kalibratie (meter per pixel) ÷ tijd tussen frames = snelheid. De tijd komt van het videoframe zelf (`requestVideoFrameCallback`), niet van de klok.

**Beperking:** de meting is 2D. Ballen die naar de camera toe of van de camera af bewegen, worden te laag gemeten. Daarom is een camera aan de zijkant (loodrecht op de tafel) belangrijk.

## Lokaal draaien

Camera-toegang vereist `https` of `localhost`:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Online zetten (GitHub Pages)

1. Ga op GitHub naar **Settings → Pages**.
2. Kies bij *Source* **Deploy from a branch**, branch `claude/intelligent-meitner-y0ghrm` (of `main`), map `/ (root)`, en klik **Save**.
3. Na ±1 minuut staat de app op https://djangostoutenburg.github.io/Tabletennis/. Open die link op je telefoon; via *Delen → Zet op beginscherm* installeer je hem als app.

## Tests

```bash
node tests/tracker.test.js                 # unit tests (detectie + snelheid)
python3 tests/make_video.py /tmp/test.webm # synthetische testvideo maken
node tests/e2e.js /tmp/test.webm           # app in Chromium laten meten
```

## Bestanden

| Bestand | Inhoud |
|---|---|
| `index.html`, `style.css` | Interface |
| `app.js` | Camera, kalibratie, meetlus, weergave, sessies |
| `tracker.js` | `BallDetector` (baldetectie) en `SpeedAnalyzer` (snelheid + slagen) |
| `sw.js`, `manifest.json`, `icon.svg` | PWA / offline |

## Ideeën voor later

- Snelheid in 3D met twee camera's of tafelhoeken-kalibratie (homografie)
- Spin-detectie
- Automatische tafelherkenning voor kalibratie
- Grafieken per sessie, records, delen
