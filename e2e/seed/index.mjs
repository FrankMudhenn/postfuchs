import { abzeichen } from './abzeichen.mjs'
import { ablageRegeln } from './ablage-regeln.mjs'
import { ablage } from './ablage.mjs'
import { absender } from './absender.mjs'
import { altbestand } from './altbestand.mjs'
import { analysekosten } from './analysekosten.mjs'
import { aufgabenDatumsoptionen } from './aufgaben-datumsoptionen.mjs'
import { aufgaben } from './aufgaben.mjs'
import { basis } from './basis.mjs'
import { briefAnsicht } from './brief-ansicht.mjs'
import { gekreuzteMahnung } from './gekreuzte-mahnung.mjs'
import { konten } from './konten.mjs'
import { notizen } from './notizen.mjs'
import { ohneAnalyse } from './ohne-analyse.mjs'
import { ordnerAblegen } from './ordner-ablegen.mjs'
import { papierkorb } from './papierkorb.mjs'
import { regal } from './regal.mjs'
import { sammelzahlung } from './sammelzahlung.mjs'
import { seitengrenze } from './seitengrenze.mjs'
import { vertraege } from './vertraege.mjs'
import { vorgangZuordnen } from './vorgang-zuordnen.mjs'
import { zahlungVonHand } from './zahlung-von-hand.mjs'
import { zahlungen } from './zahlungen.mjs'
import { zurueckstellen } from './zurueckstellen.mjs'

// Each package adds its own module and appends its seed here. Use only invented data.
// Every seed gets the SQLite database and { archiveDir } for invented files.
export const seeds = [
  basis,
  konten,
  ablage,
  vertraege,
  zahlungen,
  altbestand,
  papierkorb,
  absender,
  sammelzahlung,
  notizen,
  aufgaben,
  zurueckstellen,
  zahlungVonHand,
  gekreuzteMahnung,
  analysekosten,
  regal,
  ordnerAblegen,
  ablageRegeln,
  seitengrenze,
  aufgabenDatumsoptionen,
  ohneAnalyse,
  abzeichen,
  vorgangZuordnen,
  briefAnsicht,
]
