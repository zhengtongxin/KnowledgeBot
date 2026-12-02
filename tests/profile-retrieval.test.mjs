import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { retrieveEvidence } = require("../api/retrieve.js");
const workspace = JSON.parse(await readFile(new URL("../outputs/tongxin-public-profile-workspace.json", import.meta.url), "utf8"));

const technologies = retrieveEvidence("What OCBC technologies did Tongxin use?", workspace.sources, {
  profile: "recall",
  topK: 48
});
const technologyEvidence = technologies.evidence.map((item) => item.sentence).join("\n");
assert.match(technologyEvidence, /Apache/i);
assert.match(technologyEvidence, /OAuth/i);
assert.match(technologyEvidence, /OpenShift/i);
assert.match(technologyEvidence, /Control-M/i);

const education = retrieveEvidence("What did Tongxin study at NUS?", workspace.sources, {
  profile: "recall",
  topK: 48
});
const educationEvidence = education.evidence.map((item) => item.sentence).join("\n");
assert.match(educationEvidence, /Bachelor/i);
assert.match(educationEvidence, /Business Administration|Economics/i);

const career = retrieveEvidence("Summarize Tongxin career", workspace.sources, {
  profile: "recall",
  topK: 48
});
const careerEvidence = career.evidence.map((item) => item.sentence).join("\n");
const companies = ["Xiaomi", "OCBC", "nucon", "JD.com"].filter((company) => careerEvidence.includes(company));
assert.ok(companies.length >= 3, `Career synthesis missed coverage: ${companies.join(", ")}`);
assert.doesNotMatch(careerEvidence, /^Earlier experience$/im);

console.log("Profile retrieval checks passed: technologies, education, and career synthesis.");
