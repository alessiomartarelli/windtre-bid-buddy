import { test } from "node:test";
import assert from "node:assert/strict";
import { canvassAnswerFlags } from "../shared/bisuiteClassification.ts";

const q = (domandaTesto, risposta) => ({ domandaTesto, risposta });

test("Netflix solo con risposta SI, sul fisso", () => {
  assert.equal(canvassAnswerFlags("fisso", [q("NETFLIX", "SI")]).netflix, true);
  assert.equal(canvassAnswerFlags("fisso", [q("NETFLIX", "NO")]).netflix, undefined);
  assert.equal(canvassAnswerFlags("mobile", [q("NETFLIX", "SI")]).netflix, undefined);
});

test("telefono VAR e finanziato, solo sul mobile", () => {
  const domande = [q("TELEFONO INCLUSO VAR - P. IVA", "SI"), q("TELEFONO INCLUSO FINDOMESTIC", "NO")];
  assert.deepEqual(canvassAnswerFlags("mobile", domande), { telefonoVar: true, telefonoFinanziato: undefined });
  assert.equal(canvassAnswerFlags("mobile", [q("TELEFONO INCLUSO COMPASS", "SI")]).telefonoFinanziato, true);
  assert.deepEqual(canvassAnswerFlags("cb", domande), {});
});
