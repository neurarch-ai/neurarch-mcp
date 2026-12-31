// src/utils/policy/types.ts
var CHECKERS = ["layout", "serve", "data-fit", "memory", "lint", "change", "budget", "policy", "admission", "pin"];

// src/utils/policy/schema.ts
var SCHEMA_ID = "https://neurarch.com/schema/neurarch-policy-v1.json";
var POLICY_FILE_NAMES = [".neurarch.yml", ".neurarch.yaml"];
var RULE_KEY = /^(\*|[a-z][a-z0-9-]*\/(\*|[a-z0-9][a-z0-9.-]*))$/;
var DATE = /^\d{4}-\d{2}-\d{2}$/;
var LEVELS = ["off", "info", "warn", "block"];
var PRESET_REF = /^(neurarch>[a-z0-9-]+|local>.+|github>[\w.-]+\/[\w.-]+(\/\/[^#\s]+)?(#[^\s]+)?)$/;
var POLICY_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: SCHEMA_ID,
  title: "Neurarch policy file (.neurarch.yml)",
  description: "What the Neurarch pre-checks treat as blocking in this repository: rule severities, budget lines, defaults, presets, and waivers that carry an owner and an expiry.",
  type: "object",
  additionalProperties: false,
  required: ["version"],
  properties: {
    $schema: { type: "string" },
    version: { const: 1, description: "Schema version. Only 1 exists." },
    extends: {
      description: "Presets merged before this file, in order; this file wins. `neurarch>recommended`, `local>path/to/preset.yml`, `github>org/repo//path.yml#tag`.",
      oneOf: [
        { type: "string", pattern: PRESET_REF.source },
        { type: "array", items: { type: "string", pattern: PRESET_REF.source } }
      ]
    },
    ignore_presets: {
      type: "array",
      items: { type: "string" },
      description: "Preset references to skip wherever they appear in the extends chain."
    },
    defaults: {
      type: "object",
      additionalProperties: false,
      properties: {
        gpu: { type: "string", description: "Card a check assumes when the command names none, e.g. h100." },
        cards: { type: "array", items: { type: "string" }, description: "The fleet: the cards a fit is judged against." },
        headroom: { type: "number", minimum: 1, maximum: 2, description: "Multiplier on a predicted peak before it is compared with a card (default 1.15)." },
        seq_len: { type: "integer", minimum: 1, description: "Tokens per sample a check assumes when the command names none." },
        modelaudit: { type: "boolean", description: "Run ModelAudit (promptfoo/modelaudit, when it is installed) over the weights scan and gate find on this machine, as if --modelaudit were given. --no-modelaudit turns it off for one run." }
      }
    },
    rules: {
      type: "object",
      description: "Severity per rule id: off, info, warn or block. Keys are `<checker>/<rule>`, `<checker>/*` or `*`; the most specific key wins.",
      propertyNames: { pattern: RULE_KEY.source },
      additionalProperties: { enum: LEVELS }
    },
    budget: {
      type: "object",
      additionalProperties: false,
      properties: {
        max_params: {
          description: "Largest parameter count a model may have, as a number or 8B / 800M / 1.5e9.",
          oneOf: [{ type: "number", exclusiveMinimum: 0 }, { type: "string", pattern: "^\\d+(\\.\\d+)?\\s*([kKmMbBtT]|e\\d+)?$" }]
        },
        max_cost_per_run_usd: { type: "number", exclusiveMinimum: 0, description: "Largest quoted cost of one run, in USD at list price." },
        cards_allowed: { type: "array", items: { type: "string" }, description: "Cards a job may request. `a100` allows every A100." }
      }
    },
    engines: {
      type: "array",
      items: { enum: ["vllm", "sglang", "llamacpp"] },
      description: "Serving engines a launch may use. Absent or empty: any."
    },
    renamed_rules: {
      type: "object",
      description: "Old rule id -> new rule id, so a rename never invalidates a waiver or an override.",
      propertyNames: { pattern: RULE_KEY.source },
      additionalProperties: { type: "string", pattern: RULE_KEY.source }
    },
    waivers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rule"],
        properties: {
          rule: { type: "string", pattern: RULE_KEY.source },
          model: { type: "string", description: "Glob over the model id." },
          path: { type: "string", description: "Glob over the repo-relative source path." },
          cluster: { type: "string", description: "Glob over the cluster name." },
          reason: { type: "string", description: "Why this is accepted. A waiver with no reason does not apply." },
          owner: { type: "string", description: "Who renews or removes it. A waiver with no owner does not apply." },
          created: { type: "string", description: "YYYY-MM-DD. When absent: the git blame date of the line, else the first run that saw it (recorded)." },
          expires: { type: "string", description: "YYYY-MM-DD, last day the waiver applies. Absent or unreadable: created + 30 days, never forever." }
        }
      }
    }
  }
};
function parseCount(v) {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)\s*([kKmMbBtT]|e\d+)?$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const s2 = m[2];
  if (!s2) return n;
  if (s2[0] === "e") return n * 10 ** Number(s2.slice(1));
  return n * { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[s2.toLowerCase()];
}
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var strList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
function dateString(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "string") return v.trim();
  return void 0;
}
function isValidDate(s2) {
  if (!s2 || !DATE.test(s2)) return false;
  const d = /* @__PURE__ */ new Date(`${s2}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s2;
}
function readPolicyDoc(raw, waiverLines = []) {
  const errors = [];
  if (!isObj(raw)) return { errors: ["the file is not a mapping (expected `version: 1` and keys under it)"] };
  const known = Object.keys(POLICY_SCHEMA.properties);
  for (const k of Object.keys(raw)) if (!known.includes(k)) errors.push(`unknown key \`${k}\` (known: ${known.filter((x) => x !== "$schema").join(", ")})`);
  if (raw.version !== 1) errors.push(`\`version\` must be 1, got ${JSON.stringify(raw.version)}`);
  let ext = [];
  if (raw.extends != null) {
    if (typeof raw.extends === "string") ext = [raw.extends];
    else if (strList(raw.extends)) ext = raw.extends;
    else errors.push("`extends` must be a preset reference or a list of them");
    for (const e of ext) if (!PRESET_REF.test(e)) errors.push(`\`extends\`: ${JSON.stringify(e)} is not a preset reference (neurarch>name, local>path, github>org/repo//path#tag)`);
  }
  if (raw.ignore_presets != null && !strList(raw.ignore_presets)) errors.push("`ignore_presets` must be a list of strings");
  const defaults = {};
  if (raw.defaults != null) {
    if (!isObj(raw.defaults)) errors.push("`defaults` must be a mapping");
    else {
      const d = raw.defaults;
      for (const k of Object.keys(d)) if (!["gpu", "cards", "headroom", "seq_len", "modelaudit"].includes(k)) errors.push(`\`defaults\`: unknown key \`${k}\` (gpu, cards, headroom, seq_len, modelaudit)`);
      if (d.gpu != null) {
        if (typeof d.gpu === "string") defaults.gpu = d.gpu;
        else errors.push("`defaults.gpu` must be a string");
      }
      if (d.cards != null) {
        if (strList(d.cards)) defaults.cards = d.cards;
        else errors.push("`defaults.cards` must be a list of card names");
      }
      if (d.headroom != null) {
        if (typeof d.headroom === "number" && d.headroom >= 1 && d.headroom <= 2) defaults.headroom = d.headroom;
        else errors.push("`defaults.headroom` must be a number from 1 to 2");
      }
      if (d.modelaudit != null) {
        if (typeof d.modelaudit === "boolean") defaults.modelaudit = d.modelaudit;
        else errors.push("`defaults.modelaudit` must be true or false");
      }
      if (d.seq_len != null) {
        if (Number.isInteger(d.seq_len) && d.seq_len >= 1) defaults.seq_len = d.seq_len;
        else errors.push("`defaults.seq_len` must be a positive integer");
      }
    }
  }
  const rules = {};
  if (raw.rules != null) {
    if (!isObj(raw.rules)) errors.push("`rules` must be a mapping of rule id to off | info | warn | block");
    else for (const [k, v] of Object.entries(raw.rules)) {
      if (!RULE_KEY.test(k)) {
        errors.push(`\`rules\`: ${JSON.stringify(k)} is not a rule id (checker/rule, checker/*, or *)`);
        continue;
      }
      if (!LEVELS.includes(v)) {
        errors.push(`\`rules.${k}\` must be one of off, info, warn, block; got ${JSON.stringify(v)}`);
        continue;
      }
      rules[k] = v;
    }
  }
  const budget = {};
  if (raw.budget != null) {
    if (!isObj(raw.budget)) errors.push("`budget` must be a mapping");
    else {
      const b = raw.budget;
      for (const k of Object.keys(b)) if (!["max_params", "max_cost_per_run_usd", "cards_allowed"].includes(k)) errors.push(`\`budget\`: unknown key \`${k}\` (max_params, max_cost_per_run_usd, cards_allowed)`);
      if (b.max_params != null) {
        const n = parseCount(b.max_params);
        if (n == null) errors.push(`\`budget.max_params\` must be a count like 8B, 800M or 8000000000; got ${JSON.stringify(b.max_params)}`);
        else budget.max_params = n;
      }
      if (b.max_cost_per_run_usd != null) {
        if (typeof b.max_cost_per_run_usd === "number" && b.max_cost_per_run_usd > 0) budget.max_cost_per_run_usd = b.max_cost_per_run_usd;
        else errors.push("`budget.max_cost_per_run_usd` must be a positive number");
      }
      if (b.cards_allowed != null) {
        if (strList(b.cards_allowed)) budget.cards_allowed = b.cards_allowed;
        else errors.push("`budget.cards_allowed` must be a list of card names");
      }
    }
  }
  let engines;
  if (raw.engines != null) {
    if (!strList(raw.engines)) errors.push("`engines` must be a list (vllm, sglang, llamacpp)");
    else {
      engines = raw.engines;
      for (const e of engines) if (!["vllm", "sglang", "llamacpp"].includes(e)) errors.push(`\`engines\`: unknown engine ${JSON.stringify(e)} (vllm, sglang, llamacpp)`);
    }
  }
  const renamed = {};
  if (raw.renamed_rules != null) {
    if (!isObj(raw.renamed_rules)) errors.push("`renamed_rules` must be a mapping of old id to new id");
    else for (const [k, v] of Object.entries(raw.renamed_rules)) {
      if (!RULE_KEY.test(k) || typeof v !== "string" || !RULE_KEY.test(v)) errors.push(`\`renamed_rules\`: ${k} -> ${JSON.stringify(v)} must map a rule id to a rule id`);
      else renamed[k] = v;
    }
  }
  const waivers = [];
  if (raw.waivers != null) {
    if (!Array.isArray(raw.waivers)) errors.push("`waivers` must be a list");
    else raw.waivers.forEach((w, i) => {
      const at2 = `\`waivers[${i}]\`${waiverLines[i] ? ` (line ${waiverLines[i]})` : ""}`;
      if (!isObj(w)) {
        errors.push(`${at2} must be a mapping`);
        return;
      }
      for (const k of Object.keys(w)) if (!["rule", "model", "path", "cluster", "reason", "owner", "created", "expires"].includes(k)) errors.push(`${at2}: unknown key \`${k}\``);
      if (typeof w.rule !== "string" || !RULE_KEY.test(w.rule)) {
        errors.push(`${at2}: \`rule\` must be a rule id (checker/rule)`);
        return;
      }
      for (const k of ["model", "path", "cluster", "reason", "owner"]) {
        if (w[k] != null && typeof w[k] !== "string") errors.push(`${at2}: \`${k}\` must be a string`);
      }
      waivers.push({
        rule: w.rule,
        model: w.model,
        path: w.path,
        cluster: w.cluster,
        reason: w.reason,
        owner: w.owner,
        created: dateString(w.created),
        expires: dateString(w.expires),
        line: waiverLines[i]
      });
    });
  }
  if (errors.length) return { errors };
  return {
    errors,
    doc: {
      version: 1,
      extends: ext,
      ignore_presets: raw.ignore_presets ?? [],
      defaults,
      rules,
      budget,
      engines,
      renamed_rules: renamed,
      waivers
    }
  };
}
function waiverFromDoc(w, origin) {
  const { line, ...rest } = w;
  return { ...rest, origin: { ...origin, line: line ?? origin.line } };
}

// node_modules/yaml/browser/dist/nodes/identity.js
var ALIAS = /* @__PURE__ */ Symbol.for("yaml.alias");
var DOC = /* @__PURE__ */ Symbol.for("yaml.document");
var MAP = /* @__PURE__ */ Symbol.for("yaml.map");
var PAIR = /* @__PURE__ */ Symbol.for("yaml.pair");
var SCALAR = /* @__PURE__ */ Symbol.for("yaml.scalar");
var SEQ = /* @__PURE__ */ Symbol.for("yaml.seq");
var NODE_TYPE = /* @__PURE__ */ Symbol.for("yaml.node.type");
var isAlias = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === ALIAS;
var isDocument = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === DOC;
var isMap = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === MAP;
var isPair = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === PAIR;
var isScalar = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === SCALAR;
var isSeq = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === SEQ;
function isCollection(node) {
  if (node && typeof node === "object")
    switch (node[NODE_TYPE]) {
      case MAP:
      case SEQ:
        return true;
    }
  return false;
}
function isNode(node) {
  if (node && typeof node === "object")
    switch (node[NODE_TYPE]) {
      case ALIAS:
      case MAP:
      case SCALAR:
      case SEQ:
        return true;
    }
  return false;
}
var hasAnchor = (node) => (isScalar(node) || isCollection(node)) && !!node.anchor;

// node_modules/yaml/browser/dist/visit.js
var BREAK = /* @__PURE__ */ Symbol("break visit");
var SKIP = /* @__PURE__ */ Symbol("skip children");
var REMOVE = /* @__PURE__ */ Symbol("remove node");
function visit(node, visitor) {
  const visitor_ = initVisitor(visitor);
  if (isDocument(node)) {
    const cd = visit_(null, node.contents, visitor_, Object.freeze([node]));
    if (cd === REMOVE)
      node.contents = null;
  } else
    visit_(null, node, visitor_, Object.freeze([]));
}
visit.BREAK = BREAK;
visit.SKIP = SKIP;
visit.REMOVE = REMOVE;
function visit_(key, node, visitor, path) {
  const ctrl = callVisitor(key, node, visitor, path);
  if (isNode(ctrl) || isPair(ctrl)) {
    replaceNode(key, path, ctrl);
    return visit_(key, ctrl, visitor, path);
  }
  if (typeof ctrl !== "symbol") {
    if (isCollection(node)) {
      path = Object.freeze(path.concat(node));
      for (let i = 0; i < node.items.length; ++i) {
        const ci = visit_(i, node.items[i], visitor, path);
        if (typeof ci === "number")
          i = ci - 1;
        else if (ci === BREAK)
          return BREAK;
        else if (ci === REMOVE) {
          node.items.splice(i, 1);
          i -= 1;
        }
      }
    } else if (isPair(node)) {
      path = Object.freeze(path.concat(node));
      const ck = visit_("key", node.key, visitor, path);
      if (ck === BREAK)
        return BREAK;
      else if (ck === REMOVE)
        node.key = null;
      const cv = visit_("value", node.value, visitor, path);
      if (cv === BREAK)
        return BREAK;
      else if (cv === REMOVE)
        node.value = null;
    }
  }
  return ctrl;
}
async function visitAsync(node, visitor) {
  const visitor_ = initVisitor(visitor);
  if (isDocument(node)) {
    const cd = await visitAsync_(null, node.contents, visitor_, Object.freeze([node]));
    if (cd === REMOVE)
      node.contents = null;
  } else
    await visitAsync_(null, node, visitor_, Object.freeze([]));
}
visitAsync.BREAK = BREAK;
visitAsync.SKIP = SKIP;
visitAsync.REMOVE = REMOVE;
async function visitAsync_(key, node, visitor, path) {
  const ctrl = await callVisitor(key, node, visitor, path);
  if (isNode(ctrl) || isPair(ctrl)) {
    replaceNode(key, path, ctrl);
    return visitAsync_(key, ctrl, visitor, path);
  }
  if (typeof ctrl !== "symbol") {
    if (isCollection(node)) {
      path = Object.freeze(path.concat(node));
      for (let i = 0; i < node.items.length; ++i) {
        const ci = await visitAsync_(i, node.items[i], visitor, path);
        if (typeof ci === "number")
          i = ci - 1;
        else if (ci === BREAK)
          return BREAK;
        else if (ci === REMOVE) {
          node.items.splice(i, 1);
          i -= 1;
        }
      }
    } else if (isPair(node)) {
      path = Object.freeze(path.concat(node));
      const ck = await visitAsync_("key", node.key, visitor, path);
      if (ck === BREAK)
        return BREAK;
      else if (ck === REMOVE)
        node.key = null;
      const cv = await visitAsync_("value", node.value, visitor, path);
      if (cv === BREAK)
        return BREAK;
      else if (cv === REMOVE)
        node.value = null;
    }
  }
  return ctrl;
}
function initVisitor(visitor) {
  if (typeof visitor === "object" && (visitor.Collection || visitor.Node || visitor.Value)) {
    return Object.assign({
      Alias: visitor.Node,
      Map: visitor.Node,
      Scalar: visitor.Node,
      Seq: visitor.Node
    }, visitor.Value && {
      Map: visitor.Value,
      Scalar: visitor.Value,
      Seq: visitor.Value
    }, visitor.Collection && {
      Map: visitor.Collection,
      Seq: visitor.Collection
    }, visitor);
  }
  return visitor;
}
function callVisitor(key, node, visitor, path) {
  if (typeof visitor === "function")
    return visitor(key, node, path);
  if (isMap(node))
    return visitor.Map?.(key, node, path);
  if (isSeq(node))
    return visitor.Seq?.(key, node, path);
  if (isPair(node))
    return visitor.Pair?.(key, node, path);
  if (isScalar(node))
    return visitor.Scalar?.(key, node, path);
  if (isAlias(node))
    return visitor.Alias?.(key, node, path);
  return void 0;
}
function replaceNode(key, path, node) {
  const parent = path[path.length - 1];
  if (isCollection(parent)) {
    parent.items[key] = node;
  } else if (isPair(parent)) {
    if (key === "key")
      parent.key = node;
    else
      parent.value = node;
  } else if (isDocument(parent)) {
    parent.contents = node;
  } else {
    const pt = isAlias(parent) ? "alias" : "scalar";
    throw new Error(`Cannot replace node with ${pt} parent`);
  }
}

// node_modules/yaml/browser/dist/doc/directives.js
var escapeChars = {
  "!": "%21",
  ",": "%2C",
  "[": "%5B",
  "]": "%5D",
  "{": "%7B",
  "}": "%7D"
};
var escapeTagName = (tn) => tn.replace(/[!,[\]{}]/g, (ch) => escapeChars[ch]);
var Directives = class _Directives {
  constructor(yaml, tags) {
    this.docStart = null;
    this.docEnd = false;
    this.yaml = Object.assign({}, _Directives.defaultYaml, yaml);
    this.tags = Object.assign({}, _Directives.defaultTags, tags);
  }
  clone() {
    const copy = new _Directives(this.yaml, this.tags);
    copy.docStart = this.docStart;
    return copy;
  }
  /**
   * During parsing, get a Directives instance for the current document and
   * update the stream state according to the current version's spec.
   */
  atDocument() {
    const res = new _Directives(this.yaml, this.tags);
    switch (this.yaml.version) {
      case "1.1":
        this.atNextDocument = true;
        break;
      case "1.2":
        this.atNextDocument = false;
        this.yaml = {
          explicit: _Directives.defaultYaml.explicit,
          version: "1.2"
        };
        this.tags = Object.assign({}, _Directives.defaultTags);
        break;
    }
    return res;
  }
  /**
   * @param onError - May be called even if the action was successful
   * @returns `true` on success
   */
  add(line, onError) {
    if (this.atNextDocument) {
      this.yaml = { explicit: _Directives.defaultYaml.explicit, version: "1.1" };
      this.tags = Object.assign({}, _Directives.defaultTags);
      this.atNextDocument = false;
    }
    const parts = line.trim().split(/[ \t]+/);
    const name = parts.shift();
    switch (name) {
      case "%TAG": {
        if (parts.length !== 2) {
          onError(0, "%TAG directive should contain exactly two parts");
          if (parts.length < 2)
            return false;
        }
        const [handle, prefix] = parts;
        this.tags[handle] = prefix;
        return true;
      }
      case "%YAML": {
        this.yaml.explicit = true;
        if (parts.length !== 1) {
          onError(0, "%YAML directive should contain exactly one part");
          return false;
        }
        const [version] = parts;
        if (version === "1.1" || version === "1.2") {
          this.yaml.version = version;
          return true;
        } else {
          const isValid = /^\d+\.\d+$/.test(version);
          onError(6, `Unsupported YAML version ${version}`, isValid);
          return false;
        }
      }
      default:
        onError(0, `Unknown directive ${name}`, true);
        return false;
    }
  }
  /**
   * Resolves a tag, matching handles to those defined in %TAG directives.
   *
   * @returns Resolved tag, which may also be the non-specific tag `'!'` or a
   *   `'!local'` tag, or `null` if unresolvable.
   */
  tagName(source, onError) {
    if (source === "!")
      return "!";
    if (source[0] !== "!") {
      onError(`Not a valid tag: ${source}`);
      return null;
    }
    if (source[1] === "<") {
      const verbatim = source.slice(2, -1);
      if (verbatim === "!" || verbatim === "!!") {
        onError(`Verbatim tags aren't resolved, so ${source} is invalid.`);
        return null;
      }
      if (source[source.length - 1] !== ">")
        onError("Verbatim tags must end with a >");
      return verbatim;
    }
    const [, handle, suffix] = source.match(/^(.*!)([^!]*)$/s);
    if (!suffix)
      onError(`The ${source} tag has no suffix`);
    const prefix = this.tags[handle];
    if (prefix) {
      try {
        return prefix + decodeURIComponent(suffix);
      } catch (error) {
        onError(String(error));
        return null;
      }
    }
    if (handle === "!")
      return source;
    onError(`Could not resolve tag: ${source}`);
    return null;
  }
  /**
   * Given a fully resolved tag, returns its printable string form,
   * taking into account current tag prefixes and defaults.
   */
  tagString(tag) {
    for (const [handle, prefix] of Object.entries(this.tags)) {
      if (tag.startsWith(prefix))
        return handle + escapeTagName(tag.substring(prefix.length));
    }
    return tag[0] === "!" ? tag : `!<${tag}>`;
  }
  toString(doc) {
    const lines = this.yaml.explicit ? [`%YAML ${this.yaml.version || "1.2"}`] : [];
    const tagEntries = Object.entries(this.tags);
    let tagNames;
    if (doc && tagEntries.length > 0 && isNode(doc.contents)) {
      const tags = {};
      visit(doc.contents, (_key, node) => {
        if (isNode(node) && node.tag)
          tags[node.tag] = true;
      });
      tagNames = Object.keys(tags);
    } else
      tagNames = [];
    for (const [handle, prefix] of tagEntries) {
      if (handle === "!!" && prefix === "tag:yaml.org,2002:")
        continue;
      if (!doc || tagNames.some((tn) => tn.startsWith(prefix)))
        lines.push(`%TAG ${handle} ${prefix}`);
    }
    return lines.join("\n");
  }
};
Directives.defaultYaml = { explicit: false, version: "1.2" };
Directives.defaultTags = { "!!": "tag:yaml.org,2002:" };

// node_modules/yaml/browser/dist/doc/anchors.js
function anchorIsValid(anchor) {
  if (/[\x00-\x19\s,[\]{}]/.test(anchor)) {
    const sa = JSON.stringify(anchor);
    const msg = `Anchor must not contain whitespace or control characters: ${sa}`;
    throw new Error(msg);
  }
  return true;
}
function anchorNames(root) {
  const anchors = /* @__PURE__ */ new Set();
  visit(root, {
    Value(_key, node) {
      if (node.anchor)
        anchors.add(node.anchor);
    }
  });
  return anchors;
}
function findNewAnchor(prefix, exclude) {
  for (let i = 1; true; ++i) {
    const name = `${prefix}${i}`;
    if (!exclude.has(name))
      return name;
  }
}
function createNodeAnchors(doc, prefix) {
  const aliasObjects = [];
  const sourceObjects = /* @__PURE__ */ new Map();
  let prevAnchors = null;
  return {
    onAnchor: (source) => {
      aliasObjects.push(source);
      prevAnchors ?? (prevAnchors = anchorNames(doc));
      const anchor = findNewAnchor(prefix, prevAnchors);
      prevAnchors.add(anchor);
      return anchor;
    },
    /**
     * With circular references, the source node is only resolved after all
     * of its child nodes are. This is why anchors are set only after all of
     * the nodes have been created.
     */
    setAnchors: () => {
      for (const source of aliasObjects) {
        const ref = sourceObjects.get(source);
        if (typeof ref === "object" && ref.anchor && (isScalar(ref.node) || isCollection(ref.node))) {
          ref.node.anchor = ref.anchor;
        } else {
          const error = new Error("Failed to resolve repeated object (this should not happen)");
          error.source = source;
          throw error;
        }
      }
    },
    sourceObjects
  };
}

// node_modules/yaml/browser/dist/doc/applyReviver.js
function applyReviver(reviver, obj3, key, val) {
  if (val && typeof val === "object") {
    if (Array.isArray(val)) {
      for (let i = 0, len = val.length; i < len; ++i) {
        const v0 = val[i];
        const v1 = applyReviver(reviver, val, String(i), v0);
        if (v1 === void 0)
          delete val[i];
        else if (v1 !== v0)
          val[i] = v1;
      }
    } else if (val instanceof Map) {
      for (const k of Array.from(val.keys())) {
        const v0 = val.get(k);
        const v1 = applyReviver(reviver, val, k, v0);
        if (v1 === void 0)
          val.delete(k);
        else if (v1 !== v0)
          val.set(k, v1);
      }
    } else if (val instanceof Set) {
      for (const v0 of Array.from(val)) {
        const v1 = applyReviver(reviver, val, v0, v0);
        if (v1 === void 0)
          val.delete(v0);
        else if (v1 !== v0) {
          val.delete(v0);
          val.add(v1);
        }
      }
    } else {
      for (const [k, v0] of Object.entries(val)) {
        const v1 = applyReviver(reviver, val, k, v0);
        if (v1 === void 0)
          delete val[k];
        else if (v1 !== v0)
          val[k] = v1;
      }
    }
  }
  return reviver.call(obj3, key, val);
}

// node_modules/yaml/browser/dist/nodes/toJS.js
function toJS(value, arg, ctx) {
  if (Array.isArray(value))
    return value.map((v, i) => toJS(v, String(i), ctx));
  if (value && typeof value.toJSON === "function") {
    if (!ctx || !hasAnchor(value))
      return value.toJSON(arg, ctx);
    const data = { aliasCount: 0, count: 1, res: void 0 };
    ctx.anchors.set(value, data);
    ctx.onCreate = (res2) => {
      data.res = res2;
      delete ctx.onCreate;
    };
    const res = value.toJSON(arg, ctx);
    if (ctx.onCreate)
      ctx.onCreate(res);
    return res;
  }
  if (typeof value === "bigint" && !ctx?.keep)
    return Number(value);
  return value;
}

// node_modules/yaml/browser/dist/nodes/Node.js
var NodeBase = class {
  constructor(type) {
    Object.defineProperty(this, NODE_TYPE, { value: type });
  }
  /** Create a copy of this node.  */
  clone() {
    const copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
    if (this.range)
      copy.range = this.range.slice();
    return copy;
  }
  /** A plain JavaScript representation of this node. */
  toJS(doc, { mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
    if (!isDocument(doc))
      throw new TypeError("A document argument is required");
    const ctx = {
      anchors: /* @__PURE__ */ new Map(),
      doc,
      keep: true,
      mapAsMap: mapAsMap === true,
      mapKeyWarned: false,
      maxAliasCount: typeof maxAliasCount === "number" ? maxAliasCount : 100
    };
    const res = toJS(this, "", ctx);
    if (typeof onAnchor === "function")
      for (const { count: count2, res: res2 } of ctx.anchors.values())
        onAnchor(res2, count2);
    return typeof reviver === "function" ? applyReviver(reviver, { "": res }, "", res) : res;
  }
};

// node_modules/yaml/browser/dist/nodes/Alias.js
var Alias = class extends NodeBase {
  constructor(source) {
    super(ALIAS);
    this.source = source;
    Object.defineProperty(this, "tag", {
      set() {
        throw new Error("Alias nodes cannot have tags");
      }
    });
  }
  /**
   * Resolve the value of this alias within `doc`, finding the last
   * instance of the `source` anchor before this node.
   */
  resolve(doc, ctx) {
    if (ctx?.maxAliasCount === 0)
      throw new ReferenceError("Alias resolution is disabled");
    let nodes;
    if (ctx?.aliasResolveCache) {
      nodes = ctx.aliasResolveCache;
    } else {
      nodes = [];
      visit(doc, {
        Node: (_key, node) => {
          if (isAlias(node) || hasAnchor(node))
            nodes.push(node);
        }
      });
      if (ctx)
        ctx.aliasResolveCache = nodes;
    }
    let found = void 0;
    for (const node of nodes) {
      if (node === this)
        break;
      if (node.anchor === this.source)
        found = node;
    }
    return found;
  }
  toJSON(_arg, ctx) {
    if (!ctx)
      return { source: this.source };
    const { anchors, doc, maxAliasCount } = ctx;
    const source = this.resolve(doc, ctx);
    if (!source) {
      const msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
      throw new ReferenceError(msg);
    }
    let data = anchors.get(source);
    if (!data) {
      toJS(source, null, ctx);
      data = anchors.get(source);
    }
    if (data?.res === void 0) {
      const msg = "This should not happen: Alias anchor was not resolved?";
      throw new ReferenceError(msg);
    }
    if (maxAliasCount >= 0) {
      data.count += 1;
      if (data.aliasCount === 0)
        data.aliasCount = getAliasCount(doc, source, anchors);
      if (data.count * data.aliasCount > maxAliasCount) {
        const msg = "Excessive alias count indicates a resource exhaustion attack";
        throw new ReferenceError(msg);
      }
    }
    return data.res;
  }
  toString(ctx, _onComment, _onChompKeep) {
    const src = `*${this.source}`;
    if (ctx) {
      anchorIsValid(this.source);
      if (ctx.options.verifyAliasOrder && !ctx.anchors.has(this.source)) {
        const msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
        throw new Error(msg);
      }
      if (ctx.implicitKey)
        return `${src} `;
    }
    return src;
  }
};
function getAliasCount(doc, node, anchors) {
  if (isAlias(node)) {
    const source = node.resolve(doc);
    const anchor = anchors && source && anchors.get(source);
    return anchor ? anchor.count * anchor.aliasCount : 0;
  } else if (isCollection(node)) {
    let count2 = 0;
    for (const item of node.items) {
      const c = getAliasCount(doc, item, anchors);
      if (c > count2)
        count2 = c;
    }
    return count2;
  } else if (isPair(node)) {
    const kc = getAliasCount(doc, node.key, anchors);
    const vc = getAliasCount(doc, node.value, anchors);
    return Math.max(kc, vc);
  }
  return 1;
}

// node_modules/yaml/browser/dist/nodes/Scalar.js
var isScalarValue = (value) => !value || typeof value !== "function" && typeof value !== "object";
var Scalar = class extends NodeBase {
  constructor(value) {
    super(SCALAR);
    this.value = value;
  }
  toJSON(arg, ctx) {
    return ctx?.keep ? this.value : toJS(this.value, arg, ctx);
  }
  toString() {
    return String(this.value);
  }
};
Scalar.BLOCK_FOLDED = "BLOCK_FOLDED";
Scalar.BLOCK_LITERAL = "BLOCK_LITERAL";
Scalar.PLAIN = "PLAIN";
Scalar.QUOTE_DOUBLE = "QUOTE_DOUBLE";
Scalar.QUOTE_SINGLE = "QUOTE_SINGLE";

// node_modules/yaml/browser/dist/doc/createNode.js
var defaultTagPrefix = "tag:yaml.org,2002:";
function findTagObject(value, tagName, tags) {
  if (tagName) {
    const match = tags.filter((t) => t.tag === tagName);
    const tagObj = match.find((t) => !t.format) ?? match[0];
    if (!tagObj)
      throw new Error(`Tag ${tagName} not found`);
    return tagObj;
  }
  return tags.find((t) => t.identify?.(value) && !t.format);
}
function createNode(value, tagName, ctx) {
  if (isDocument(value))
    value = value.contents;
  if (isNode(value))
    return value;
  if (isPair(value)) {
    const map2 = ctx.schema[MAP].createNode?.(ctx.schema, null, ctx);
    map2.items.push(value);
    return map2;
  }
  if (value instanceof String || value instanceof Number || value instanceof Boolean || typeof BigInt !== "undefined" && value instanceof BigInt) {
    value = value.valueOf();
  }
  const { aliasDuplicateObjects, onAnchor, onTagObj, schema: schema4, sourceObjects } = ctx;
  let ref = void 0;
  if (aliasDuplicateObjects && value && typeof value === "object") {
    ref = sourceObjects.get(value);
    if (ref) {
      ref.anchor ?? (ref.anchor = onAnchor(value));
      return new Alias(ref.anchor);
    } else {
      ref = { anchor: null, node: null };
      sourceObjects.set(value, ref);
    }
  }
  if (tagName?.startsWith("!!"))
    tagName = defaultTagPrefix + tagName.slice(2);
  let tagObj = findTagObject(value, tagName, schema4.tags);
  if (!tagObj) {
    if (value && typeof value.toJSON === "function") {
      value = value.toJSON();
    }
    if (!value || typeof value !== "object") {
      const node2 = new Scalar(value);
      if (ref)
        ref.node = node2;
      return node2;
    }
    tagObj = value instanceof Map ? schema4[MAP] : Symbol.iterator in Object(value) ? schema4[SEQ] : schema4[MAP];
  }
  if (onTagObj) {
    onTagObj(tagObj);
    delete ctx.onTagObj;
  }
  const node = tagObj?.createNode ? tagObj.createNode(ctx.schema, value, ctx) : typeof tagObj?.nodeClass?.from === "function" ? tagObj.nodeClass.from(ctx.schema, value, ctx) : new Scalar(value);
  if (tagName)
    node.tag = tagName;
  else if (!tagObj.default)
    node.tag = tagObj.tag;
  if (ref)
    ref.node = node;
  return node;
}

// node_modules/yaml/browser/dist/nodes/Collection.js
function collectionFromPath(schema4, path, value) {
  let v = value;
  for (let i = path.length - 1; i >= 0; --i) {
    const k = path[i];
    if (typeof k === "number" && Number.isInteger(k) && k >= 0) {
      const a = [];
      a[k] = v;
      v = a;
    } else {
      v = /* @__PURE__ */ new Map([[k, v]]);
    }
  }
  return createNode(v, void 0, {
    aliasDuplicateObjects: false,
    keepUndefined: false,
    onAnchor: () => {
      throw new Error("This should not happen, please report a bug.");
    },
    schema: schema4,
    sourceObjects: /* @__PURE__ */ new Map()
  });
}
var isEmptyPath = (path) => path == null || typeof path === "object" && !!path[Symbol.iterator]().next().done;
var Collection = class extends NodeBase {
  constructor(type, schema4) {
    super(type);
    Object.defineProperty(this, "schema", {
      value: schema4,
      configurable: true,
      enumerable: false,
      writable: true
    });
  }
  /**
   * Create a copy of this collection.
   *
   * @param schema - If defined, overwrites the original's schema
   */
  clone(schema4) {
    const copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
    if (schema4)
      copy.schema = schema4;
    copy.items = copy.items.map((it) => isNode(it) || isPair(it) ? it.clone(schema4) : it);
    if (this.range)
      copy.range = this.range.slice();
    return copy;
  }
  /**
   * Adds a value to the collection. For `!!map` and `!!omap` the value must
   * be a Pair instance or a `{ key, value }` object, which may not have a key
   * that already exists in the map.
   */
  addIn(path, value) {
    if (isEmptyPath(path))
      this.add(value);
    else {
      const [key, ...rest] = path;
      const node = this.get(key, true);
      if (isCollection(node))
        node.addIn(rest, value);
      else if (node === void 0 && this.schema)
        this.set(key, collectionFromPath(this.schema, rest, value));
      else
        throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
    }
  }
  /**
   * Removes a value from the collection.
   * @returns `true` if the item was found and removed.
   */
  deleteIn(path) {
    const [key, ...rest] = path;
    if (rest.length === 0)
      return this.delete(key);
    const node = this.get(key, true);
    if (isCollection(node))
      return node.deleteIn(rest);
    else
      throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
  }
  /**
   * Returns item at `key`, or `undefined` if not found. By default unwraps
   * scalar values from their surrounding node; to disable set `keepScalar` to
   * `true` (collections are always returned intact).
   */
  getIn(path, keepScalar) {
    const [key, ...rest] = path;
    const node = this.get(key, true);
    if (rest.length === 0)
      return !keepScalar && isScalar(node) ? node.value : node;
    else
      return isCollection(node) ? node.getIn(rest, keepScalar) : void 0;
  }
  hasAllNullValues(allowScalar) {
    return this.items.every((node) => {
      if (!isPair(node))
        return false;
      const n = node.value;
      return n == null || allowScalar && isScalar(n) && n.value == null && !n.commentBefore && !n.comment && !n.tag;
    });
  }
  /**
   * Checks if the collection includes a value with the key `key`.
   */
  hasIn(path) {
    const [key, ...rest] = path;
    if (rest.length === 0)
      return this.has(key);
    const node = this.get(key, true);
    return isCollection(node) ? node.hasIn(rest) : false;
  }
  /**
   * Sets a value in this collection. For `!!set`, `value` needs to be a
   * boolean to add/remove the item from the set.
   */
  setIn(path, value) {
    const [key, ...rest] = path;
    if (rest.length === 0) {
      this.set(key, value);
    } else {
      const node = this.get(key, true);
      if (isCollection(node))
        node.setIn(rest, value);
      else if (node === void 0 && this.schema)
        this.set(key, collectionFromPath(this.schema, rest, value));
      else
        throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
    }
  }
};

// node_modules/yaml/browser/dist/stringify/stringifyComment.js
var stringifyComment = (str4) => str4.replace(/^(?!$)(?: $)?/gm, "#");
function indentComment(comment, indent) {
  if (/^\n+$/.test(comment))
    return comment.substring(1);
  return indent ? comment.replace(/^(?! *$)/gm, indent) : comment;
}
var lineComment = (str4, indent, comment) => str4.endsWith("\n") ? indentComment(comment, indent) : comment.includes("\n") ? "\n" + indentComment(comment, indent) : (str4.endsWith(" ") ? "" : " ") + comment;

// node_modules/yaml/browser/dist/stringify/foldFlowLines.js
var FOLD_FLOW = "flow";
var FOLD_BLOCK = "block";
var FOLD_QUOTED = "quoted";
function foldFlowLines(text2, indent, mode = "flow", { indentAtStart, lineWidth = 80, minContentWidth = 20, onFold, onOverflow } = {}) {
  if (!lineWidth || lineWidth < 0)
    return text2;
  if (lineWidth < minContentWidth)
    minContentWidth = 0;
  const endStep = Math.max(1 + minContentWidth, 1 + lineWidth - indent.length);
  if (text2.length <= endStep)
    return text2;
  const folds = [];
  const escapedFolds = {};
  let end = lineWidth - indent.length;
  if (typeof indentAtStart === "number") {
    if (indentAtStart > lineWidth - Math.max(2, minContentWidth))
      folds.push(0);
    else
      end = lineWidth - indentAtStart;
  }
  let split = void 0;
  let prev = void 0;
  let overflow = false;
  let i = -1;
  let escStart = -1;
  let escEnd = -1;
  if (mode === FOLD_BLOCK) {
    i = consumeMoreIndentedLines(text2, i, indent.length);
    if (i !== -1)
      end = i + endStep;
  }
  for (let ch; ch = text2[i += 1]; ) {
    if (mode === FOLD_QUOTED && ch === "\\") {
      escStart = i;
      switch (text2[i + 1]) {
        case "x":
          i += 3;
          break;
        case "u":
          i += 5;
          break;
        case "U":
          i += 9;
          break;
        default:
          i += 1;
      }
      escEnd = i;
    }
    if (ch === "\n") {
      if (mode === FOLD_BLOCK)
        i = consumeMoreIndentedLines(text2, i, indent.length);
      end = i + indent.length + endStep;
      split = void 0;
    } else {
      if (ch === " " && prev && prev !== " " && prev !== "\n" && prev !== "	") {
        const next = text2[i + 1];
        if (next && next !== " " && next !== "\n" && next !== "	")
          split = i;
      }
      if (i >= end) {
        if (split) {
          folds.push(split);
          end = split + endStep;
          split = void 0;
        } else if (mode === FOLD_QUOTED) {
          while (prev === " " || prev === "	") {
            prev = ch;
            ch = text2[i += 1];
            overflow = true;
          }
          const j = i > escEnd + 1 ? i - 2 : escStart - 1;
          if (escapedFolds[j])
            return text2;
          folds.push(j);
          escapedFolds[j] = true;
          end = j + endStep;
          split = void 0;
        } else {
          overflow = true;
        }
      }
    }
    prev = ch;
  }
  if (overflow && onOverflow)
    onOverflow();
  if (folds.length === 0)
    return text2;
  if (onFold)
    onFold();
  let res = text2.slice(0, folds[0]);
  for (let i2 = 0; i2 < folds.length; ++i2) {
    const fold = folds[i2];
    const end2 = folds[i2 + 1] || text2.length;
    if (fold === 0)
      res = `
${indent}${text2.slice(0, end2)}`;
    else {
      if (mode === FOLD_QUOTED && escapedFolds[fold])
        res += `${text2[fold]}\\`;
      res += `
${indent}${text2.slice(fold + 1, end2)}`;
    }
  }
  return res;
}
function consumeMoreIndentedLines(text2, i, indent) {
  let end = i;
  let start = i + 1;
  let ch = text2[start];
  while (ch === " " || ch === "	") {
    if (i < start + indent) {
      ch = text2[++i];
    } else {
      do {
        ch = text2[++i];
      } while (ch && ch !== "\n");
      end = i;
      start = i + 1;
      ch = text2[start];
    }
  }
  return end;
}

// node_modules/yaml/browser/dist/stringify/stringifyString.js
var getFoldOptions = (ctx, isBlock2) => ({
  indentAtStart: isBlock2 ? ctx.indent.length : ctx.indentAtStart,
  lineWidth: ctx.options.lineWidth,
  minContentWidth: ctx.options.minContentWidth
});
var containsDocumentMarker = (str4) => /^(%|---|\.\.\.)/m.test(str4);
function lineLengthOverLimit(str4, lineWidth, indentLength) {
  if (!lineWidth || lineWidth < 0)
    return false;
  const limit = lineWidth - indentLength;
  const strLen = str4.length;
  if (strLen <= limit)
    return false;
  for (let i = 0, start = 0; i < strLen; ++i) {
    if (str4[i] === "\n") {
      if (i - start > limit)
        return true;
      start = i + 1;
      if (strLen - start <= limit)
        return false;
    }
  }
  return true;
}
function doubleQuotedString(value, ctx) {
  const json = JSON.stringify(value);
  if (ctx.options.doubleQuotedAsJSON)
    return json;
  const { implicitKey } = ctx;
  const minMultiLineLength = ctx.options.doubleQuotedMinMultiLineLength;
  const indent = ctx.indent || (containsDocumentMarker(value) ? "  " : "");
  let str4 = "";
  let start = 0;
  for (let i = 0, ch = json[i]; ch; ch = json[++i]) {
    if (ch === " " && json[i + 1] === "\\" && json[i + 2] === "n") {
      str4 += json.slice(start, i) + "\\ ";
      i += 1;
      start = i;
      ch = "\\";
    }
    if (ch === "\\")
      switch (json[i + 1]) {
        case "u":
          {
            str4 += json.slice(start, i);
            const code = json.substr(i + 2, 4);
            switch (code) {
              case "0000":
                str4 += "\\0";
                break;
              case "0007":
                str4 += "\\a";
                break;
              case "000b":
                str4 += "\\v";
                break;
              case "001b":
                str4 += "\\e";
                break;
              case "0085":
                str4 += "\\N";
                break;
              case "00a0":
                str4 += "\\_";
                break;
              case "2028":
                str4 += "\\L";
                break;
              case "2029":
                str4 += "\\P";
                break;
              default:
                if (code.substr(0, 2) === "00")
                  str4 += "\\x" + code.substr(2);
                else
                  str4 += json.substr(i, 6);
            }
            i += 5;
            start = i + 1;
          }
          break;
        case "n":
          if (implicitKey || json[i + 2] === '"' || json.length < minMultiLineLength) {
            i += 1;
          } else {
            str4 += json.slice(start, i) + "\n\n";
            while (json[i + 2] === "\\" && json[i + 3] === "n" && json[i + 4] !== '"') {
              str4 += "\n";
              i += 2;
            }
            str4 += indent;
            if (json[i + 2] === " ")
              str4 += "\\";
            i += 1;
            start = i + 1;
          }
          break;
        default:
          i += 1;
      }
  }
  str4 = start ? str4 + json.slice(start) : json;
  return implicitKey ? str4 : foldFlowLines(str4, indent, FOLD_QUOTED, getFoldOptions(ctx, false));
}
function singleQuotedString(value, ctx) {
  if (ctx.options.singleQuote === false || ctx.implicitKey && value.includes("\n") || /[ \t]\n|\n[ \t]/.test(value))
    return doubleQuotedString(value, ctx);
  const indent = ctx.indent || (containsDocumentMarker(value) ? "  " : "");
  const res = "'" + value.replace(/'/g, "''").replace(/\n+/g, `$&
${indent}`) + "'";
  return ctx.implicitKey ? res : foldFlowLines(res, indent, FOLD_FLOW, getFoldOptions(ctx, false));
}
function quotedString(value, ctx) {
  const { singleQuote } = ctx.options;
  let qs;
  if (singleQuote === false)
    qs = doubleQuotedString;
  else {
    const hasDouble = value.includes('"');
    const hasSingle = value.includes("'");
    if (hasDouble && !hasSingle)
      qs = singleQuotedString;
    else if (hasSingle && !hasDouble)
      qs = doubleQuotedString;
    else
      qs = singleQuote ? singleQuotedString : doubleQuotedString;
  }
  return qs(value, ctx);
}
var blockEndNewlines;
try {
  blockEndNewlines = new RegExp("(^|(?<!\n))\n+(?!\n|$)", "g");
} catch {
  blockEndNewlines = /\n+(?!\n|$)/g;
}
function blockString({ comment, type, value }, ctx, onComment, onChompKeep) {
  const { blockQuote, commentString, lineWidth } = ctx.options;
  if (!blockQuote || /\n[\t ]+$/.test(value)) {
    return quotedString(value, ctx);
  }
  const indent = ctx.indent || (ctx.forceBlockIndent || containsDocumentMarker(value) ? "  " : "");
  const literal2 = blockQuote === "literal" ? true : blockQuote === "folded" || type === Scalar.BLOCK_FOLDED ? false : type === Scalar.BLOCK_LITERAL ? true : !lineLengthOverLimit(value, lineWidth, indent.length);
  if (!value)
    return literal2 ? "|\n" : ">\n";
  let chomp;
  let endStart;
  for (endStart = value.length; endStart > 0; --endStart) {
    const ch = value[endStart - 1];
    if (ch !== "\n" && ch !== "	" && ch !== " ")
      break;
  }
  let end = value.substring(endStart);
  const endNlPos = end.indexOf("\n");
  if (endNlPos === -1) {
    chomp = "-";
  } else if (value === end || endNlPos !== end.length - 1) {
    chomp = "+";
    if (onChompKeep)
      onChompKeep();
  } else {
    chomp = "";
  }
  if (end) {
    value = value.slice(0, -end.length);
    if (end[end.length - 1] === "\n")
      end = end.slice(0, -1);
    end = end.replace(blockEndNewlines, `$&${indent}`);
  }
  let startWithSpace = false;
  let startEnd;
  let startNlPos = -1;
  for (startEnd = 0; startEnd < value.length; ++startEnd) {
    const ch = value[startEnd];
    if (ch === " ")
      startWithSpace = true;
    else if (ch === "\n")
      startNlPos = startEnd;
    else
      break;
  }
  let start = value.substring(0, startNlPos < startEnd ? startNlPos + 1 : startEnd);
  if (start) {
    value = value.substring(start.length);
    start = start.replace(/\n+/g, `$&${indent}`);
  }
  const indentSize = indent ? "2" : "1";
  let header = (startWithSpace ? indentSize : "") + chomp;
  if (comment) {
    header += " " + commentString(comment.replace(/ ?[\r\n]+/g, " "));
    if (onComment)
      onComment();
  }
  if (!literal2) {
    const foldedValue = value.replace(/\n+/g, "\n$&").replace(/(?:^|\n)([\t ].*)(?:([\n\t ]*)\n(?![\n\t ]))?/g, "$1$2").replace(/\n+/g, `$&${indent}`);
    let literalFallback = false;
    const foldOptions = getFoldOptions(ctx, true);
    if (blockQuote !== "folded" && type !== Scalar.BLOCK_FOLDED) {
      foldOptions.onOverflow = () => {
        literalFallback = true;
      };
    }
    const body = foldFlowLines(`${start}${foldedValue}${end}`, indent, FOLD_BLOCK, foldOptions);
    if (!literalFallback)
      return `>${header}
${indent}${body}`;
  }
  value = value.replace(/\n+/g, `$&${indent}`);
  return `|${header}
${indent}${start}${value}${end}`;
}
function plainString(item, ctx, onComment, onChompKeep) {
  const { type, value } = item;
  const { actualString, implicitKey, indent, indentStep, inFlow } = ctx;
  if (implicitKey && value.includes("\n") || inFlow && /[[\]{},]/.test(value)) {
    return quotedString(value, ctx);
  }
  if (/^[\n\t ,[\]{}#&*!|>'"%@`]|^[?-]$|^[?-][ \t]|[\n:][ \t]|[ \t]\n|[\n\t ]#|[\n\t :]$/.test(value)) {
    return implicitKey || inFlow || !value.includes("\n") ? quotedString(value, ctx) : blockString(item, ctx, onComment, onChompKeep);
  }
  if (!implicitKey && !inFlow && type !== Scalar.PLAIN && value.includes("\n")) {
    return blockString(item, ctx, onComment, onChompKeep);
  }
  if (containsDocumentMarker(value)) {
    if (indent === "") {
      ctx.forceBlockIndent = true;
      return blockString(item, ctx, onComment, onChompKeep);
    } else if (implicitKey && indent === indentStep) {
      return quotedString(value, ctx);
    }
  }
  const str4 = value.replace(/\n+/g, `$&
${indent}`);
  if (actualString) {
    const test = (tag) => tag.default && tag.tag !== "tag:yaml.org,2002:str" && tag.test?.test(str4);
    const { compat, tags } = ctx.doc.schema;
    if (tags.some(test) || compat?.some(test))
      return quotedString(value, ctx);
  }
  return implicitKey ? str4 : foldFlowLines(str4, indent, FOLD_FLOW, getFoldOptions(ctx, false));
}
function stringifyString(item, ctx, onComment, onChompKeep) {
  const { implicitKey, inFlow } = ctx;
  const ss = typeof item.value === "string" ? item : Object.assign({}, item, { value: String(item.value) });
  let { type } = item;
  if (type !== Scalar.QUOTE_DOUBLE) {
    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u{D800}-\u{DFFF}]/u.test(ss.value))
      type = Scalar.QUOTE_DOUBLE;
  }
  const _stringify = (_type) => {
    switch (_type) {
      case Scalar.BLOCK_FOLDED:
      case Scalar.BLOCK_LITERAL:
        return implicitKey || inFlow ? quotedString(ss.value, ctx) : blockString(ss, ctx, onComment, onChompKeep);
      case Scalar.QUOTE_DOUBLE:
        return doubleQuotedString(ss.value, ctx);
      case Scalar.QUOTE_SINGLE:
        return singleQuotedString(ss.value, ctx);
      case Scalar.PLAIN:
        return plainString(ss, ctx, onComment, onChompKeep);
      default:
        return null;
    }
  };
  let res = _stringify(type);
  if (res === null) {
    const { defaultKeyType, defaultStringType } = ctx.options;
    const t = implicitKey && defaultKeyType || defaultStringType;
    res = _stringify(t);
    if (res === null)
      throw new Error(`Unsupported default string type ${t}`);
  }
  return res;
}

// node_modules/yaml/browser/dist/stringify/stringify.js
function createStringifyContext(doc, options) {
  const opt = Object.assign({
    blockQuote: true,
    commentString: stringifyComment,
    defaultKeyType: null,
    defaultStringType: "PLAIN",
    directives: null,
    doubleQuotedAsJSON: false,
    doubleQuotedMinMultiLineLength: 40,
    falseStr: "false",
    flowCollectionPadding: true,
    indentSeq: true,
    lineWidth: 80,
    minContentWidth: 20,
    nullStr: "null",
    simpleKeys: false,
    singleQuote: null,
    trailingComma: false,
    trueStr: "true",
    verifyAliasOrder: true
  }, doc.schema.toStringOptions, options);
  let inFlow;
  switch (opt.collectionStyle) {
    case "block":
      inFlow = false;
      break;
    case "flow":
      inFlow = true;
      break;
    default:
      inFlow = null;
  }
  return {
    anchors: /* @__PURE__ */ new Set(),
    doc,
    flowCollectionPadding: opt.flowCollectionPadding ? " " : "",
    indent: "",
    indentStep: typeof opt.indent === "number" ? " ".repeat(opt.indent) : "  ",
    inFlow,
    options: opt
  };
}
function getTagObject(tags, item) {
  if (item.tag) {
    const match = tags.filter((t) => t.tag === item.tag);
    if (match.length > 0)
      return match.find((t) => t.format === item.format) ?? match[0];
  }
  let tagObj = void 0;
  let obj3;
  if (isScalar(item)) {
    obj3 = item.value;
    let match = tags.filter((t) => t.identify?.(obj3));
    if (match.length > 1) {
      const testMatch = match.filter((t) => t.test);
      if (testMatch.length > 0)
        match = testMatch;
    }
    tagObj = match.find((t) => t.format === item.format) ?? match.find((t) => !t.format);
  } else {
    obj3 = item;
    tagObj = tags.find((t) => t.nodeClass && obj3 instanceof t.nodeClass);
  }
  if (!tagObj) {
    const name = obj3?.constructor?.name ?? (obj3 === null ? "null" : typeof obj3);
    throw new Error(`Tag not resolved for ${name} value`);
  }
  return tagObj;
}
function stringifyProps(node, tagObj, { anchors, doc }) {
  if (!doc.directives)
    return "";
  const props = [];
  const anchor = (isScalar(node) || isCollection(node)) && node.anchor;
  if (anchor && anchorIsValid(anchor)) {
    anchors.add(anchor);
    props.push(`&${anchor}`);
  }
  const tag = node.tag ?? (tagObj.default ? null : tagObj.tag);
  if (tag)
    props.push(doc.directives.tagString(tag));
  return props.join(" ");
}
function stringify(item, ctx, onComment, onChompKeep) {
  if (isPair(item))
    return item.toString(ctx, onComment, onChompKeep);
  if (isAlias(item)) {
    if (ctx.doc.directives)
      return item.toString(ctx);
    if (ctx.resolvedAliases?.has(item)) {
      throw new TypeError(`Cannot stringify circular structure without alias nodes`);
    } else {
      if (ctx.resolvedAliases)
        ctx.resolvedAliases.add(item);
      else
        ctx.resolvedAliases = /* @__PURE__ */ new Set([item]);
      item = item.resolve(ctx.doc);
    }
  }
  let tagObj = void 0;
  const node = isNode(item) ? item : ctx.doc.createNode(item, { onTagObj: (o) => tagObj = o });
  tagObj ?? (tagObj = getTagObject(ctx.doc.schema.tags, node));
  const props = stringifyProps(node, tagObj, ctx);
  if (props.length > 0)
    ctx.indentAtStart = (ctx.indentAtStart ?? 0) + props.length + 1;
  const str4 = typeof tagObj.stringify === "function" ? tagObj.stringify(node, ctx, onComment, onChompKeep) : isScalar(node) ? stringifyString(node, ctx, onComment, onChompKeep) : node.toString(ctx, onComment, onChompKeep);
  if (!props)
    return str4;
  return isScalar(node) || str4[0] === "{" || str4[0] === "[" ? `${props} ${str4}` : `${props}
${ctx.indent}${str4}`;
}

// node_modules/yaml/browser/dist/stringify/stringifyPair.js
function stringifyPair({ key, value }, ctx, onComment, onChompKeep) {
  const { allNullValues, doc, indent, indentStep, options: { commentString, indentSeq, simpleKeys } } = ctx;
  let keyComment = isNode(key) && key.comment || null;
  if (simpleKeys) {
    if (keyComment) {
      throw new Error("With simple keys, key nodes cannot have comments");
    }
    if (isCollection(key) || !isNode(key) && typeof key === "object") {
      const msg = "With simple keys, collection cannot be used as a key value";
      throw new Error(msg);
    }
  }
  let explicitKey = !simpleKeys && (!key || keyComment && value == null && !ctx.inFlow || isCollection(key) || (isScalar(key) ? key.type === Scalar.BLOCK_FOLDED || key.type === Scalar.BLOCK_LITERAL : typeof key === "object"));
  ctx = Object.assign({}, ctx, {
    allNullValues: false,
    implicitKey: !explicitKey && (simpleKeys || !allNullValues),
    indent: indent + indentStep
  });
  let keyCommentDone = false;
  let chompKeep = false;
  let str4 = stringify(key, ctx, () => keyCommentDone = true, () => chompKeep = true);
  if (!explicitKey && !ctx.inFlow && str4.length > 1024) {
    if (simpleKeys)
      throw new Error("With simple keys, single line scalar must not span more than 1024 characters");
    explicitKey = true;
  }
  if (ctx.inFlow) {
    if (allNullValues || value == null) {
      if (keyCommentDone && onComment)
        onComment();
      return str4 === "" ? "?" : explicitKey ? `? ${str4}` : str4;
    }
  } else if (allNullValues && !simpleKeys || value == null && explicitKey) {
    str4 = `? ${str4}`;
    if (keyComment && !keyCommentDone) {
      str4 += lineComment(str4, ctx.indent, commentString(keyComment));
    } else if (chompKeep && onChompKeep)
      onChompKeep();
    return str4;
  }
  if (keyCommentDone)
    keyComment = null;
  if (explicitKey) {
    if (keyComment)
      str4 += lineComment(str4, ctx.indent, commentString(keyComment));
    str4 = `? ${str4}
${indent}:`;
  } else {
    str4 = `${str4}:`;
    if (keyComment)
      str4 += lineComment(str4, ctx.indent, commentString(keyComment));
  }
  let vsb, vcb, valueComment;
  if (isNode(value)) {
    vsb = !!value.spaceBefore;
    vcb = value.commentBefore;
    valueComment = value.comment;
  } else {
    vsb = false;
    vcb = null;
    valueComment = null;
    if (value && typeof value === "object")
      value = doc.createNode(value);
  }
  ctx.implicitKey = false;
  if (!explicitKey && !keyComment && isScalar(value))
    ctx.indentAtStart = str4.length + 1;
  chompKeep = false;
  if (!indentSeq && indentStep.length >= 2 && !ctx.inFlow && !explicitKey && isSeq(value) && !value.flow && !value.tag && !value.anchor) {
    ctx.indent = ctx.indent.substring(2);
  }
  let valueCommentDone = false;
  const valueStr = stringify(value, ctx, () => valueCommentDone = true, () => chompKeep = true);
  let ws = " ";
  if (keyComment || vsb || vcb) {
    ws = vsb ? "\n" : "";
    if (vcb) {
      const cs = commentString(vcb);
      ws += `
${indentComment(cs, ctx.indent)}`;
    }
    if (valueStr === "" && !ctx.inFlow) {
      if (ws === "\n" && valueComment)
        ws = "\n\n";
    } else {
      ws += `
${ctx.indent}`;
    }
  } else if (!explicitKey && isCollection(value)) {
    const vs0 = valueStr[0];
    const nl0 = valueStr.indexOf("\n");
    const hasNewline = nl0 !== -1;
    const flow = ctx.inFlow ?? value.flow ?? value.items.length === 0;
    if (hasNewline || !flow) {
      let hasPropsLine = false;
      if (hasNewline && (vs0 === "&" || vs0 === "!")) {
        let sp0 = valueStr.indexOf(" ");
        if (vs0 === "&" && sp0 !== -1 && sp0 < nl0 && valueStr[sp0 + 1] === "!") {
          sp0 = valueStr.indexOf(" ", sp0 + 1);
        }
        if (sp0 === -1 || nl0 < sp0)
          hasPropsLine = true;
      }
      if (!hasPropsLine)
        ws = `
${ctx.indent}`;
    }
  } else if (valueStr === "" || valueStr[0] === "\n") {
    ws = "";
  }
  str4 += ws + valueStr;
  if (ctx.inFlow) {
    if (valueCommentDone && onComment)
      onComment();
  } else if (valueComment && !valueCommentDone) {
    str4 += lineComment(str4, ctx.indent, commentString(valueComment));
  } else if (chompKeep && onChompKeep) {
    onChompKeep();
  }
  return str4;
}

// node_modules/yaml/browser/dist/log.js
function warn(logLevel, warning) {
  if (logLevel === "debug" || logLevel === "warn") {
    console.warn(warning);
  }
}

// node_modules/yaml/browser/dist/schema/yaml-1.1/merge.js
var MERGE_KEY = "<<";
var merge = {
  identify: (value) => value === MERGE_KEY || typeof value === "symbol" && value.description === MERGE_KEY,
  default: "key",
  tag: "tag:yaml.org,2002:merge",
  test: /^<<$/,
  resolve: () => Object.assign(new Scalar(Symbol(MERGE_KEY)), {
    addToJSMap: addMergeToJSMap
  }),
  stringify: () => MERGE_KEY
};
var isMergeKey = (ctx, key) => (merge.identify(key) || isScalar(key) && (!key.type || key.type === Scalar.PLAIN) && merge.identify(key.value)) && ctx?.doc.schema.tags.some((tag) => tag.tag === merge.tag && tag.default);
function addMergeToJSMap(ctx, map2, value) {
  const source = resolveAliasValue(ctx, value);
  if (isSeq(source))
    for (const it of source.items)
      mergeValue(ctx, map2, it);
  else if (Array.isArray(source))
    for (const it of source)
      mergeValue(ctx, map2, it);
  else
    mergeValue(ctx, map2, source);
}
function mergeValue(ctx, map2, value) {
  const source = resolveAliasValue(ctx, value);
  if (!isMap(source))
    throw new Error("Merge sources must be maps or map aliases");
  const srcMap = source.toJSON(null, ctx, Map);
  for (const [key, value2] of srcMap) {
    if (map2 instanceof Map) {
      if (!map2.has(key))
        map2.set(key, value2);
    } else if (map2 instanceof Set) {
      map2.add(key);
    } else if (!Object.prototype.hasOwnProperty.call(map2, key)) {
      Object.defineProperty(map2, key, {
        value: value2,
        writable: true,
        enumerable: true,
        configurable: true
      });
    }
  }
  return map2;
}
function resolveAliasValue(ctx, value) {
  return ctx && isAlias(value) ? value.resolve(ctx.doc, ctx) : value;
}

// node_modules/yaml/browser/dist/nodes/addPairToJSMap.js
function addPairToJSMap(ctx, map2, { key, value }) {
  if (isNode(key) && key.addToJSMap)
    key.addToJSMap(ctx, map2, value);
  else if (isMergeKey(ctx, key))
    addMergeToJSMap(ctx, map2, value);
  else {
    const jsKey = toJS(key, "", ctx);
    if (map2 instanceof Map) {
      map2.set(jsKey, toJS(value, jsKey, ctx));
    } else if (map2 instanceof Set) {
      map2.add(jsKey);
    } else {
      const stringKey = stringifyKey(key, jsKey, ctx);
      const jsValue = toJS(value, stringKey, ctx);
      if (stringKey in map2)
        Object.defineProperty(map2, stringKey, {
          value: jsValue,
          writable: true,
          enumerable: true,
          configurable: true
        });
      else
        map2[stringKey] = jsValue;
    }
  }
  return map2;
}
function stringifyKey(key, jsKey, ctx) {
  if (jsKey === null)
    return "";
  if (typeof jsKey !== "object")
    return String(jsKey);
  if (isNode(key) && ctx?.doc) {
    const strCtx = createStringifyContext(ctx.doc, {});
    strCtx.anchors = /* @__PURE__ */ new Set();
    for (const node of ctx.anchors.keys())
      strCtx.anchors.add(node.anchor);
    strCtx.inFlow = true;
    strCtx.inStringifyKey = true;
    const strKey = key.toString(strCtx);
    if (!ctx.mapKeyWarned) {
      let jsonStr = JSON.stringify(strKey);
      if (jsonStr.length > 40)
        jsonStr = jsonStr.substring(0, 36) + '..."';
      warn(ctx.doc.options.logLevel, `Keys with collection values will be stringified due to JS Object restrictions: ${jsonStr}. Set mapAsMap: true to use object keys.`);
      ctx.mapKeyWarned = true;
    }
    return strKey;
  }
  return JSON.stringify(jsKey);
}

// node_modules/yaml/browser/dist/nodes/Pair.js
function createPair(key, value, ctx) {
  const k = createNode(key, void 0, ctx);
  const v = createNode(value, void 0, ctx);
  return new Pair(k, v);
}
var Pair = class _Pair {
  constructor(key, value = null) {
    Object.defineProperty(this, NODE_TYPE, { value: PAIR });
    this.key = key;
    this.value = value;
  }
  clone(schema4) {
    let { key, value } = this;
    if (isNode(key))
      key = key.clone(schema4);
    if (isNode(value))
      value = value.clone(schema4);
    return new _Pair(key, value);
  }
  toJSON(_, ctx) {
    const pair = ctx?.mapAsMap ? /* @__PURE__ */ new Map() : {};
    return addPairToJSMap(ctx, pair, this);
  }
  toString(ctx, onComment, onChompKeep) {
    return ctx?.doc ? stringifyPair(this, ctx, onComment, onChompKeep) : JSON.stringify(this);
  }
};

// node_modules/yaml/browser/dist/stringify/stringifyCollection.js
function stringifyCollection(collection, ctx, options) {
  const flow = ctx.inFlow ?? collection.flow;
  const stringify4 = flow ? stringifyFlowCollection : stringifyBlockCollection;
  return stringify4(collection, ctx, options);
}
function stringifyBlockCollection({ comment, items }, ctx, { blockItemPrefix, flowChars, itemIndent, onChompKeep, onComment }) {
  const { indent, options: { commentString } } = ctx;
  const itemCtx = Object.assign({}, ctx, { indent: itemIndent, type: null });
  let chompKeep = false;
  const lines = [];
  for (let i = 0; i < items.length; ++i) {
    const item = items[i];
    let comment2 = null;
    if (isNode(item)) {
      if (!chompKeep && item.spaceBefore)
        lines.push("");
      addCommentBefore(ctx, lines, item.commentBefore, chompKeep);
      if (item.comment)
        comment2 = item.comment;
    } else if (isPair(item)) {
      const ik = isNode(item.key) ? item.key : null;
      if (ik) {
        if (!chompKeep && ik.spaceBefore)
          lines.push("");
        addCommentBefore(ctx, lines, ik.commentBefore, chompKeep);
      }
    }
    chompKeep = false;
    let str5 = stringify(item, itemCtx, () => comment2 = null, () => chompKeep = true);
    if (comment2)
      str5 += lineComment(str5, itemIndent, commentString(comment2));
    if (chompKeep && comment2)
      chompKeep = false;
    lines.push(blockItemPrefix + str5);
  }
  let str4;
  if (lines.length === 0) {
    str4 = flowChars.start + flowChars.end;
  } else {
    str4 = lines[0];
    for (let i = 1; i < lines.length; ++i) {
      const line = lines[i];
      str4 += line ? `
${indent}${line}` : "\n";
    }
  }
  if (comment) {
    str4 += "\n" + indentComment(commentString(comment), indent);
    if (onComment)
      onComment();
  } else if (chompKeep && onChompKeep)
    onChompKeep();
  return str4;
}
function stringifyFlowCollection({ items }, ctx, { flowChars, itemIndent }) {
  const { indent, indentStep, flowCollectionPadding: fcPadding, options: { commentString } } = ctx;
  itemIndent += indentStep;
  const itemCtx = Object.assign({}, ctx, {
    indent: itemIndent,
    inFlow: true,
    type: null
  });
  let reqNewline = false;
  let linesAtValue = 0;
  const lines = [];
  for (let i = 0; i < items.length; ++i) {
    const item = items[i];
    let comment = null;
    if (isNode(item)) {
      if (item.spaceBefore)
        lines.push("");
      addCommentBefore(ctx, lines, item.commentBefore, false);
      if (item.comment)
        comment = item.comment;
    } else if (isPair(item)) {
      const ik = isNode(item.key) ? item.key : null;
      if (ik) {
        if (ik.spaceBefore)
          lines.push("");
        addCommentBefore(ctx, lines, ik.commentBefore, false);
        if (ik.comment)
          reqNewline = true;
      }
      const iv = isNode(item.value) ? item.value : null;
      if (iv) {
        if (iv.comment)
          comment = iv.comment;
        if (iv.commentBefore)
          reqNewline = true;
      } else if (item.value == null && ik?.comment) {
        comment = ik.comment;
      }
    }
    if (comment)
      reqNewline = true;
    let str4 = stringify(item, itemCtx, () => comment = null);
    reqNewline || (reqNewline = lines.length > linesAtValue || str4.includes("\n"));
    if (i < items.length - 1) {
      str4 += ",";
    } else if (ctx.options.trailingComma) {
      if (ctx.options.lineWidth > 0) {
        reqNewline || (reqNewline = lines.reduce((sum2, line) => sum2 + line.length + 2, 2) + (str4.length + 2) > ctx.options.lineWidth);
      }
      if (reqNewline) {
        str4 += ",";
      }
    }
    if (comment)
      str4 += lineComment(str4, itemIndent, commentString(comment));
    lines.push(str4);
    linesAtValue = lines.length;
  }
  const { start, end } = flowChars;
  if (lines.length === 0) {
    return start + end;
  } else {
    if (!reqNewline) {
      const len = lines.reduce((sum2, line) => sum2 + line.length + 2, 2);
      reqNewline = ctx.options.lineWidth > 0 && len > ctx.options.lineWidth;
    }
    if (reqNewline) {
      let str4 = start;
      for (const line of lines)
        str4 += line ? `
${indentStep}${indent}${line}` : "\n";
      return `${str4}
${indent}${end}`;
    } else {
      return `${start}${fcPadding}${lines.join(" ")}${fcPadding}${end}`;
    }
  }
}
function addCommentBefore({ indent, options: { commentString } }, lines, comment, chompKeep) {
  if (comment && chompKeep)
    comment = comment.replace(/^\n+/, "");
  if (comment) {
    const ic = indentComment(commentString(comment), indent);
    lines.push(ic.trimStart());
  }
}

// node_modules/yaml/browser/dist/nodes/YAMLMap.js
function findPair(items, key) {
  const k = isScalar(key) ? key.value : key;
  for (const it of items) {
    if (isPair(it)) {
      if (it.key === key || it.key === k)
        return it;
      if (isScalar(it.key) && it.key.value === k)
        return it;
    }
  }
  return void 0;
}
var YAMLMap = class extends Collection {
  static get tagName() {
    return "tag:yaml.org,2002:map";
  }
  constructor(schema4) {
    super(MAP, schema4);
    this.items = [];
  }
  /**
   * A generic collection parsing method that can be extended
   * to other node classes that inherit from YAMLMap
   */
  static from(schema4, obj3, ctx) {
    const { keepUndefined, replacer } = ctx;
    const map2 = new this(schema4);
    const add = (key, value) => {
      if (typeof replacer === "function")
        value = replacer.call(obj3, key, value);
      else if (Array.isArray(replacer) && !replacer.includes(key))
        return;
      if (value !== void 0 || keepUndefined)
        map2.items.push(createPair(key, value, ctx));
    };
    if (obj3 instanceof Map) {
      for (const [key, value] of obj3)
        add(key, value);
    } else if (obj3 && typeof obj3 === "object") {
      for (const key of Object.keys(obj3))
        add(key, obj3[key]);
    }
    if (typeof schema4.sortMapEntries === "function") {
      map2.items.sort(schema4.sortMapEntries);
    }
    return map2;
  }
  /**
   * Adds a value to the collection.
   *
   * @param overwrite - If not set `true`, using a key that is already in the
   *   collection will throw. Otherwise, overwrites the previous value.
   */
  add(pair, overwrite) {
    let _pair;
    if (isPair(pair))
      _pair = pair;
    else if (!pair || typeof pair !== "object" || !("key" in pair)) {
      _pair = new Pair(pair, pair?.value);
    } else
      _pair = new Pair(pair.key, pair.value);
    const prev = findPair(this.items, _pair.key);
    const sortEntries = this.schema?.sortMapEntries;
    if (prev) {
      if (!overwrite)
        throw new Error(`Key ${_pair.key} already set`);
      if (isScalar(prev.value) && isScalarValue(_pair.value))
        prev.value.value = _pair.value;
      else
        prev.value = _pair.value;
    } else if (sortEntries) {
      const i = this.items.findIndex((item) => sortEntries(_pair, item) < 0);
      if (i === -1)
        this.items.push(_pair);
      else
        this.items.splice(i, 0, _pair);
    } else {
      this.items.push(_pair);
    }
  }
  delete(key) {
    const it = findPair(this.items, key);
    if (!it)
      return false;
    const del = this.items.splice(this.items.indexOf(it), 1);
    return del.length > 0;
  }
  get(key, keepScalar) {
    const it = findPair(this.items, key);
    const node = it?.value;
    return (!keepScalar && isScalar(node) ? node.value : node) ?? void 0;
  }
  has(key) {
    return !!findPair(this.items, key);
  }
  set(key, value) {
    this.add(new Pair(key, value), true);
  }
  /**
   * @param ctx - Conversion context, originally set in Document#toJS()
   * @param {Class} Type - If set, forces the returned collection type
   * @returns Instance of Type, Map, or Object
   */
  toJSON(_, ctx, Type) {
    const map2 = Type ? new Type() : ctx?.mapAsMap ? /* @__PURE__ */ new Map() : {};
    if (ctx?.onCreate)
      ctx.onCreate(map2);
    for (const item of this.items)
      addPairToJSMap(ctx, map2, item);
    return map2;
  }
  toString(ctx, onComment, onChompKeep) {
    if (!ctx)
      return JSON.stringify(this);
    for (const item of this.items) {
      if (!isPair(item))
        throw new Error(`Map items must all be pairs; found ${JSON.stringify(item)} instead`);
    }
    if (!ctx.allNullValues && this.hasAllNullValues(false))
      ctx = Object.assign({}, ctx, { allNullValues: true });
    return stringifyCollection(this, ctx, {
      blockItemPrefix: "",
      flowChars: { start: "{", end: "}" },
      itemIndent: ctx.indent || "",
      onChompKeep,
      onComment
    });
  }
};

// node_modules/yaml/browser/dist/schema/common/map.js
var map = {
  collection: "map",
  default: true,
  nodeClass: YAMLMap,
  tag: "tag:yaml.org,2002:map",
  resolve(map2, onError) {
    if (!isMap(map2))
      onError("Expected a mapping for this tag");
    return map2;
  },
  createNode: (schema4, obj3, ctx) => YAMLMap.from(schema4, obj3, ctx)
};

// node_modules/yaml/browser/dist/nodes/YAMLSeq.js
var YAMLSeq = class extends Collection {
  static get tagName() {
    return "tag:yaml.org,2002:seq";
  }
  constructor(schema4) {
    super(SEQ, schema4);
    this.items = [];
  }
  add(value) {
    this.items.push(value);
  }
  /**
   * Removes a value from the collection.
   *
   * `key` must contain a representation of an integer for this to succeed.
   * It may be wrapped in a `Scalar`.
   *
   * @returns `true` if the item was found and removed.
   */
  delete(key) {
    const idx = asItemIndex(key);
    if (typeof idx !== "number")
      return false;
    const del = this.items.splice(idx, 1);
    return del.length > 0;
  }
  get(key, keepScalar) {
    const idx = asItemIndex(key);
    if (typeof idx !== "number")
      return void 0;
    const it = this.items[idx];
    return !keepScalar && isScalar(it) ? it.value : it;
  }
  /**
   * Checks if the collection includes a value with the key `key`.
   *
   * `key` must contain a representation of an integer for this to succeed.
   * It may be wrapped in a `Scalar`.
   */
  has(key) {
    const idx = asItemIndex(key);
    return typeof idx === "number" && idx < this.items.length;
  }
  /**
   * Sets a value in this collection. For `!!set`, `value` needs to be a
   * boolean to add/remove the item from the set.
   *
   * If `key` does not contain a representation of an integer, this will throw.
   * It may be wrapped in a `Scalar`.
   */
  set(key, value) {
    const idx = asItemIndex(key);
    if (typeof idx !== "number")
      throw new Error(`Expected a valid index, not ${key}.`);
    const prev = this.items[idx];
    if (isScalar(prev) && isScalarValue(value))
      prev.value = value;
    else
      this.items[idx] = value;
  }
  toJSON(_, ctx) {
    const seq2 = [];
    if (ctx?.onCreate)
      ctx.onCreate(seq2);
    let i = 0;
    for (const item of this.items)
      seq2.push(toJS(item, String(i++), ctx));
    return seq2;
  }
  toString(ctx, onComment, onChompKeep) {
    if (!ctx)
      return JSON.stringify(this);
    return stringifyCollection(this, ctx, {
      blockItemPrefix: "- ",
      flowChars: { start: "[", end: "]" },
      itemIndent: (ctx.indent || "") + "  ",
      onChompKeep,
      onComment
    });
  }
  static from(schema4, obj3, ctx) {
    const { replacer } = ctx;
    const seq2 = new this(schema4);
    if (obj3 && Symbol.iterator in Object(obj3)) {
      let i = 0;
      for (let it of obj3) {
        if (typeof replacer === "function") {
          const key = obj3 instanceof Set ? it : String(i++);
          it = replacer.call(obj3, key, it);
        }
        seq2.items.push(createNode(it, void 0, ctx));
      }
    }
    return seq2;
  }
};
function asItemIndex(key) {
  let idx = isScalar(key) ? key.value : key;
  if (idx && typeof idx === "string")
    idx = Number(idx);
  return typeof idx === "number" && Number.isInteger(idx) && idx >= 0 ? idx : null;
}

// node_modules/yaml/browser/dist/schema/common/seq.js
var seq = {
  collection: "seq",
  default: true,
  nodeClass: YAMLSeq,
  tag: "tag:yaml.org,2002:seq",
  resolve(seq2, onError) {
    if (!isSeq(seq2))
      onError("Expected a sequence for this tag");
    return seq2;
  },
  createNode: (schema4, obj3, ctx) => YAMLSeq.from(schema4, obj3, ctx)
};

// node_modules/yaml/browser/dist/schema/common/string.js
var string = {
  identify: (value) => typeof value === "string",
  default: true,
  tag: "tag:yaml.org,2002:str",
  resolve: (str4) => str4,
  stringify(item, ctx, onComment, onChompKeep) {
    ctx = Object.assign({ actualString: true }, ctx);
    return stringifyString(item, ctx, onComment, onChompKeep);
  }
};

// node_modules/yaml/browser/dist/schema/common/null.js
var nullTag = {
  identify: (value) => value == null,
  createNode: () => new Scalar(null),
  default: true,
  tag: "tag:yaml.org,2002:null",
  test: /^(?:~|[Nn]ull|NULL)?$/,
  resolve: () => new Scalar(null),
  stringify: ({ source }, ctx) => typeof source === "string" && nullTag.test.test(source) ? source : ctx.options.nullStr
};

// node_modules/yaml/browser/dist/schema/core/bool.js
var boolTag = {
  identify: (value) => typeof value === "boolean",
  default: true,
  tag: "tag:yaml.org,2002:bool",
  test: /^(?:[Tt]rue|TRUE|[Ff]alse|FALSE)$/,
  resolve: (str4) => new Scalar(str4[0] === "t" || str4[0] === "T"),
  stringify({ source, value }, ctx) {
    if (source && boolTag.test.test(source)) {
      const sv = source[0] === "t" || source[0] === "T";
      if (value === sv)
        return source;
    }
    return value ? ctx.options.trueStr : ctx.options.falseStr;
  }
};

// node_modules/yaml/browser/dist/stringify/stringifyNumber.js
function stringifyNumber({ format, minFractionDigits, tag, value }) {
  if (typeof value === "bigint")
    return String(value);
  const num3 = typeof value === "number" ? value : Number(value);
  if (!isFinite(num3))
    return isNaN(num3) ? ".nan" : num3 < 0 ? "-.inf" : ".inf";
  let n = Object.is(value, -0) ? "-0" : JSON.stringify(value);
  if (!format && minFractionDigits && (!tag || tag === "tag:yaml.org,2002:float") && /^-?\d/.test(n) && !n.includes("e")) {
    let i = n.indexOf(".");
    if (i < 0) {
      i = n.length;
      n += ".";
    }
    let d = minFractionDigits - (n.length - i - 1);
    while (d-- > 0)
      n += "0";
  }
  return n;
}

// node_modules/yaml/browser/dist/schema/core/float.js
var floatNaN = {
  identify: (value) => typeof value === "number",
  default: true,
  tag: "tag:yaml.org,2002:float",
  test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
  resolve: (str4) => str4.slice(-3).toLowerCase() === "nan" ? NaN : str4[0] === "-" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY,
  stringify: stringifyNumber
};
var floatExp = {
  identify: (value) => typeof value === "number",
  default: true,
  tag: "tag:yaml.org,2002:float",
  format: "EXP",
  test: /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)[eE][-+]?[0-9]+$/,
  resolve: (str4) => parseFloat(str4),
  stringify(node) {
    const num3 = Number(node.value);
    return isFinite(num3) ? num3.toExponential() : stringifyNumber(node);
  }
};
var float = {
  identify: (value) => typeof value === "number",
  default: true,
  tag: "tag:yaml.org,2002:float",
  test: /^[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*)$/,
  resolve(str4) {
    const node = new Scalar(parseFloat(str4));
    const dot = str4.indexOf(".");
    if (dot !== -1 && str4[str4.length - 1] === "0")
      node.minFractionDigits = str4.length - dot - 1;
    return node;
  },
  stringify: stringifyNumber
};

// node_modules/yaml/browser/dist/schema/core/int.js
var intIdentify = (value) => typeof value === "bigint" || Number.isInteger(value);
var intResolve = (str4, offset, radix, { intAsBigInt }) => intAsBigInt ? BigInt(str4) : parseInt(str4.substring(offset), radix);
function intStringify(node, radix, prefix) {
  const { value } = node;
  if (intIdentify(value) && value >= 0)
    return prefix + value.toString(radix);
  return stringifyNumber(node);
}
var intOct = {
  identify: (value) => intIdentify(value) && value >= 0,
  default: true,
  tag: "tag:yaml.org,2002:int",
  format: "OCT",
  test: /^0o[0-7]+$/,
  resolve: (str4, _onError, opt) => intResolve(str4, 2, 8, opt),
  stringify: (node) => intStringify(node, 8, "0o")
};
var int = {
  identify: intIdentify,
  default: true,
  tag: "tag:yaml.org,2002:int",
  test: /^[-+]?[0-9]+$/,
  resolve: (str4, _onError, opt) => intResolve(str4, 0, 10, opt),
  stringify: stringifyNumber
};
var intHex = {
  identify: (value) => intIdentify(value) && value >= 0,
  default: true,
  tag: "tag:yaml.org,2002:int",
  format: "HEX",
  test: /^0x[0-9a-fA-F]+$/,
  resolve: (str4, _onError, opt) => intResolve(str4, 2, 16, opt),
  stringify: (node) => intStringify(node, 16, "0x")
};

// node_modules/yaml/browser/dist/schema/core/schema.js
var schema = [
  map,
  seq,
  string,
  nullTag,
  boolTag,
  intOct,
  int,
  intHex,
  floatNaN,
  floatExp,
  float
];

// node_modules/yaml/browser/dist/schema/json/schema.js
function intIdentify2(value) {
  return typeof value === "bigint" || Number.isInteger(value);
}
var stringifyJSON = ({ value }) => JSON.stringify(value);
var jsonScalars = [
  {
    identify: (value) => typeof value === "string",
    default: true,
    tag: "tag:yaml.org,2002:str",
    resolve: (str4) => str4,
    stringify: stringifyJSON
  },
  {
    identify: (value) => value == null,
    createNode: () => new Scalar(null),
    default: true,
    tag: "tag:yaml.org,2002:null",
    test: /^null$/,
    resolve: () => null,
    stringify: stringifyJSON
  },
  {
    identify: (value) => typeof value === "boolean",
    default: true,
    tag: "tag:yaml.org,2002:bool",
    test: /^true$|^false$/,
    resolve: (str4) => str4 === "true",
    stringify: stringifyJSON
  },
  {
    identify: intIdentify2,
    default: true,
    tag: "tag:yaml.org,2002:int",
    test: /^-?(?:0|[1-9][0-9]*)$/,
    resolve: (str4, _onError, { intAsBigInt }) => intAsBigInt ? BigInt(str4) : parseInt(str4, 10),
    stringify: ({ value }) => intIdentify2(value) ? value.toString() : JSON.stringify(value)
  },
  {
    identify: (value) => typeof value === "number",
    default: true,
    tag: "tag:yaml.org,2002:float",
    test: /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?$/,
    resolve: (str4) => parseFloat(str4),
    stringify: stringifyJSON
  }
];
var jsonError = {
  default: true,
  tag: "",
  test: /^/,
  resolve(str4, onError) {
    onError(`Unresolved plain scalar ${JSON.stringify(str4)}`);
    return str4;
  }
};
var schema2 = [map, seq].concat(jsonScalars, jsonError);

// node_modules/yaml/browser/dist/schema/yaml-1.1/binary.js
var binary = {
  identify: (value) => value instanceof Uint8Array,
  // Buffer inherits from Uint8Array
  default: false,
  tag: "tag:yaml.org,2002:binary",
  /**
   * Returns a Buffer in node and an Uint8Array in browsers
   *
   * To use the resulting buffer as an image, you'll want to do something like:
   *
   *   const blob = new Blob([buffer], { type: 'image/jpeg' })
   *   document.querySelector('#photo').src = URL.createObjectURL(blob)
   */
  resolve(src, onError) {
    if (typeof atob === "function") {
      const str4 = atob(src.replace(/[\n\r]/g, ""));
      const buffer = new Uint8Array(str4.length);
      for (let i = 0; i < str4.length; ++i)
        buffer[i] = str4.charCodeAt(i);
      return buffer;
    } else {
      onError("This environment does not support reading binary tags; either Buffer or atob is required");
      return src;
    }
  },
  stringify({ comment, type, value }, ctx, onComment, onChompKeep) {
    if (!value)
      return "";
    const buf = value;
    let str4;
    if (typeof btoa === "function") {
      let s2 = "";
      for (let i = 0; i < buf.length; ++i)
        s2 += String.fromCharCode(buf[i]);
      str4 = btoa(s2);
    } else {
      throw new Error("This environment does not support writing binary tags; either Buffer or btoa is required");
    }
    type ?? (type = Scalar.BLOCK_LITERAL);
    if (type !== Scalar.QUOTE_DOUBLE) {
      const lineWidth = Math.max(ctx.options.lineWidth - ctx.indent.length, ctx.options.minContentWidth);
      const n = Math.ceil(str4.length / lineWidth);
      const lines = new Array(n);
      for (let i = 0, o = 0; i < n; ++i, o += lineWidth) {
        lines[i] = str4.substr(o, lineWidth);
      }
      str4 = lines.join(type === Scalar.BLOCK_LITERAL ? "\n" : " ");
    }
    return stringifyString({ comment, type, value: str4 }, ctx, onComment, onChompKeep);
  }
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/pairs.js
function resolvePairs(seq2, onError) {
  if (isSeq(seq2)) {
    for (let i = 0; i < seq2.items.length; ++i) {
      let item = seq2.items[i];
      if (isPair(item))
        continue;
      else if (isMap(item)) {
        if (item.items.length > 1)
          onError("Each pair must have its own sequence indicator");
        const pair = item.items[0] || new Pair(new Scalar(null));
        if (item.commentBefore)
          pair.key.commentBefore = pair.key.commentBefore ? `${item.commentBefore}
${pair.key.commentBefore}` : item.commentBefore;
        if (item.comment) {
          const cn = pair.value ?? pair.key;
          cn.comment = cn.comment ? `${item.comment}
${cn.comment}` : item.comment;
        }
        item = pair;
      }
      seq2.items[i] = isPair(item) ? item : new Pair(item);
    }
  } else
    onError("Expected a sequence for this tag");
  return seq2;
}
function createPairs(schema4, iterable, ctx) {
  const { replacer } = ctx;
  const pairs2 = new YAMLSeq(schema4);
  pairs2.tag = "tag:yaml.org,2002:pairs";
  let i = 0;
  if (iterable && Symbol.iterator in Object(iterable))
    for (let it of iterable) {
      if (typeof replacer === "function")
        it = replacer.call(iterable, String(i++), it);
      let key, value;
      if (Array.isArray(it)) {
        if (it.length === 2) {
          key = it[0];
          value = it[1];
        } else
          throw new TypeError(`Expected [key, value] tuple: ${it}`);
      } else if (it && it instanceof Object) {
        const keys = Object.keys(it);
        if (keys.length === 1) {
          key = keys[0];
          value = it[key];
        } else {
          throw new TypeError(`Expected tuple with one key, not ${keys.length} keys`);
        }
      } else {
        key = it;
      }
      pairs2.items.push(createPair(key, value, ctx));
    }
  return pairs2;
}
var pairs = {
  collection: "seq",
  default: false,
  tag: "tag:yaml.org,2002:pairs",
  resolve: resolvePairs,
  createNode: createPairs
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/omap.js
var YAMLOMap = class _YAMLOMap extends YAMLSeq {
  constructor() {
    super();
    this.add = YAMLMap.prototype.add.bind(this);
    this.delete = YAMLMap.prototype.delete.bind(this);
    this.get = YAMLMap.prototype.get.bind(this);
    this.has = YAMLMap.prototype.has.bind(this);
    this.set = YAMLMap.prototype.set.bind(this);
    this.tag = _YAMLOMap.tag;
  }
  /**
   * If `ctx` is given, the return type is actually `Map<unknown, unknown>`,
   * but TypeScript won't allow widening the signature of a child method.
   */
  toJSON(_, ctx) {
    if (!ctx)
      return super.toJSON(_);
    const map2 = /* @__PURE__ */ new Map();
    if (ctx?.onCreate)
      ctx.onCreate(map2);
    for (const pair of this.items) {
      let key, value;
      if (isPair(pair)) {
        key = toJS(pair.key, "", ctx);
        value = toJS(pair.value, key, ctx);
      } else {
        key = toJS(pair, "", ctx);
      }
      if (map2.has(key))
        throw new Error("Ordered maps must not include duplicate keys");
      map2.set(key, value);
    }
    return map2;
  }
  static from(schema4, iterable, ctx) {
    const pairs2 = createPairs(schema4, iterable, ctx);
    const omap2 = new this();
    omap2.items = pairs2.items;
    return omap2;
  }
};
YAMLOMap.tag = "tag:yaml.org,2002:omap";
var omap = {
  collection: "seq",
  identify: (value) => value instanceof Map,
  nodeClass: YAMLOMap,
  default: false,
  tag: "tag:yaml.org,2002:omap",
  resolve(seq2, onError) {
    const pairs2 = resolvePairs(seq2, onError);
    const seenKeys = [];
    for (const { key } of pairs2.items) {
      if (isScalar(key)) {
        if (seenKeys.includes(key.value)) {
          onError(`Ordered maps must not include duplicate keys: ${key.value}`);
        } else {
          seenKeys.push(key.value);
        }
      }
    }
    return Object.assign(new YAMLOMap(), pairs2);
  },
  createNode: (schema4, iterable, ctx) => YAMLOMap.from(schema4, iterable, ctx)
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/bool.js
function boolStringify({ value, source }, ctx) {
  const boolObj = value ? trueTag : falseTag;
  if (source && boolObj.test.test(source))
    return source;
  return value ? ctx.options.trueStr : ctx.options.falseStr;
}
var trueTag = {
  identify: (value) => value === true,
  default: true,
  tag: "tag:yaml.org,2002:bool",
  test: /^(?:Y|y|[Yy]es|YES|[Tt]rue|TRUE|[Oo]n|ON)$/,
  resolve: () => new Scalar(true),
  stringify: boolStringify
};
var falseTag = {
  identify: (value) => value === false,
  default: true,
  tag: "tag:yaml.org,2002:bool",
  test: /^(?:N|n|[Nn]o|NO|[Ff]alse|FALSE|[Oo]ff|OFF)$/,
  resolve: () => new Scalar(false),
  stringify: boolStringify
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/float.js
var floatNaN2 = {
  identify: (value) => typeof value === "number",
  default: true,
  tag: "tag:yaml.org,2002:float",
  test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
  resolve: (str4) => str4.slice(-3).toLowerCase() === "nan" ? NaN : str4[0] === "-" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY,
  stringify: stringifyNumber
};
var floatExp2 = {
  identify: (value) => typeof value === "number",
  default: true,
  tag: "tag:yaml.org,2002:float",
  format: "EXP",
  test: /^[-+]?(?:[0-9][0-9_]*)?(?:\.[0-9_]*)?[eE][-+]?[0-9]+$/,
  resolve: (str4) => parseFloat(str4.replace(/_/g, "")),
  stringify(node) {
    const num3 = Number(node.value);
    return isFinite(num3) ? num3.toExponential() : stringifyNumber(node);
  }
};
var float2 = {
  identify: (value) => typeof value === "number",
  default: true,
  tag: "tag:yaml.org,2002:float",
  test: /^[-+]?(?:[0-9][0-9_]*)?\.[0-9_]*$/,
  resolve(str4) {
    const node = new Scalar(parseFloat(str4.replace(/_/g, "")));
    const dot = str4.indexOf(".");
    if (dot !== -1) {
      const f = str4.substring(dot + 1).replace(/_/g, "");
      if (f[f.length - 1] === "0")
        node.minFractionDigits = f.length;
    }
    return node;
  },
  stringify: stringifyNumber
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/int.js
var intIdentify3 = (value) => typeof value === "bigint" || Number.isInteger(value);
function intResolve2(str4, offset, radix, { intAsBigInt }) {
  const sign = str4[0];
  if (sign === "-" || sign === "+")
    offset += 1;
  str4 = str4.substring(offset).replace(/_/g, "");
  if (intAsBigInt) {
    switch (radix) {
      case 2:
        str4 = `0b${str4}`;
        break;
      case 8:
        str4 = `0o${str4}`;
        break;
      case 16:
        str4 = `0x${str4}`;
        break;
    }
    const n2 = BigInt(str4);
    return sign === "-" ? BigInt(-1) * n2 : n2;
  }
  const n = parseInt(str4, radix);
  return sign === "-" ? -1 * n : n;
}
function intStringify2(node, radix, prefix) {
  const { value } = node;
  if (intIdentify3(value)) {
    const str4 = value.toString(radix);
    return value < 0 ? "-" + prefix + str4.substr(1) : prefix + str4;
  }
  return stringifyNumber(node);
}
var intBin = {
  identify: intIdentify3,
  default: true,
  tag: "tag:yaml.org,2002:int",
  format: "BIN",
  test: /^[-+]?0b[0-1_]+$/,
  resolve: (str4, _onError, opt) => intResolve2(str4, 2, 2, opt),
  stringify: (node) => intStringify2(node, 2, "0b")
};
var intOct2 = {
  identify: intIdentify3,
  default: true,
  tag: "tag:yaml.org,2002:int",
  format: "OCT",
  test: /^[-+]?0[0-7_]+$/,
  resolve: (str4, _onError, opt) => intResolve2(str4, 1, 8, opt),
  stringify: (node) => intStringify2(node, 8, "0")
};
var int2 = {
  identify: intIdentify3,
  default: true,
  tag: "tag:yaml.org,2002:int",
  test: /^[-+]?[0-9][0-9_]*$/,
  resolve: (str4, _onError, opt) => intResolve2(str4, 0, 10, opt),
  stringify: stringifyNumber
};
var intHex2 = {
  identify: intIdentify3,
  default: true,
  tag: "tag:yaml.org,2002:int",
  format: "HEX",
  test: /^[-+]?0x[0-9a-fA-F_]+$/,
  resolve: (str4, _onError, opt) => intResolve2(str4, 2, 16, opt),
  stringify: (node) => intStringify2(node, 16, "0x")
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/set.js
var YAMLSet = class _YAMLSet extends YAMLMap {
  constructor(schema4) {
    super(schema4);
    this.tag = _YAMLSet.tag;
  }
  add(key) {
    let pair;
    if (isPair(key))
      pair = key;
    else if (key && typeof key === "object" && "key" in key && "value" in key && key.value === null)
      pair = new Pair(key.key, null);
    else
      pair = new Pair(key, null);
    const prev = findPair(this.items, pair.key);
    if (!prev)
      this.items.push(pair);
  }
  /**
   * If `keepPair` is `true`, returns the Pair matching `key`.
   * Otherwise, returns the value of that Pair's key.
   */
  get(key, keepPair) {
    const pair = findPair(this.items, key);
    return !keepPair && isPair(pair) ? isScalar(pair.key) ? pair.key.value : pair.key : pair;
  }
  set(key, value) {
    if (typeof value !== "boolean")
      throw new Error(`Expected boolean value for set(key, value) in a YAML set, not ${typeof value}`);
    const prev = findPair(this.items, key);
    if (prev && !value) {
      this.items.splice(this.items.indexOf(prev), 1);
    } else if (!prev && value) {
      this.items.push(new Pair(key));
    }
  }
  toJSON(_, ctx) {
    return super.toJSON(_, ctx, Set);
  }
  toString(ctx, onComment, onChompKeep) {
    if (!ctx)
      return JSON.stringify(this);
    if (this.hasAllNullValues(true))
      return super.toString(Object.assign({}, ctx, { allNullValues: true }), onComment, onChompKeep);
    else
      throw new Error("Set items must all have null values");
  }
  static from(schema4, iterable, ctx) {
    const { replacer } = ctx;
    const set2 = new this(schema4);
    if (iterable && Symbol.iterator in Object(iterable))
      for (let value of iterable) {
        if (typeof replacer === "function")
          value = replacer.call(iterable, value, value);
        set2.items.push(createPair(value, null, ctx));
      }
    return set2;
  }
};
YAMLSet.tag = "tag:yaml.org,2002:set";
var set = {
  collection: "map",
  identify: (value) => value instanceof Set,
  nodeClass: YAMLSet,
  default: false,
  tag: "tag:yaml.org,2002:set",
  createNode: (schema4, iterable, ctx) => YAMLSet.from(schema4, iterable, ctx),
  resolve(map2, onError) {
    if (isMap(map2)) {
      if (map2.hasAllNullValues(true))
        return Object.assign(new YAMLSet(), map2);
      else
        onError("Set items must all have null values");
    } else
      onError("Expected a mapping for this tag");
    return map2;
  }
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/timestamp.js
function parseSexagesimal(str4, asBigInt) {
  const sign = str4[0];
  const parts = sign === "-" || sign === "+" ? str4.substring(1) : str4;
  const num3 = (n) => asBigInt ? BigInt(n) : Number(n);
  const res = parts.replace(/_/g, "").split(":").reduce((res2, p) => res2 * num3(60) + num3(p), num3(0));
  return sign === "-" ? num3(-1) * res : res;
}
function stringifySexagesimal(node) {
  let { value } = node;
  let num3 = (n) => n;
  if (typeof value === "bigint")
    num3 = (n) => BigInt(n);
  else if (isNaN(value) || !isFinite(value))
    return stringifyNumber(node);
  let sign = "";
  if (value < 0) {
    sign = "-";
    value *= num3(-1);
  }
  const _60 = num3(60);
  const parts = [value % _60];
  if (value < 60) {
    parts.unshift(0);
  } else {
    value = (value - parts[0]) / _60;
    parts.unshift(value % _60);
    if (value >= 60) {
      value = (value - parts[0]) / _60;
      parts.unshift(value);
    }
  }
  return sign + parts.map((n) => String(n).padStart(2, "0")).join(":").replace(/000000\d*$/, "");
}
var intTime = {
  identify: (value) => typeof value === "bigint" || Number.isInteger(value),
  default: true,
  tag: "tag:yaml.org,2002:int",
  format: "TIME",
  test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+$/,
  resolve: (str4, _onError, { intAsBigInt }) => parseSexagesimal(str4, intAsBigInt),
  stringify: stringifySexagesimal
};
var floatTime = {
  identify: (value) => typeof value === "number",
  default: true,
  tag: "tag:yaml.org,2002:float",
  format: "TIME",
  test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*$/,
  resolve: (str4) => parseSexagesimal(str4, false),
  stringify: stringifySexagesimal
};
var timestamp = {
  identify: (value) => value instanceof Date,
  default: true,
  tag: "tag:yaml.org,2002:timestamp",
  // If the time zone is omitted, the timestamp is assumed to be specified in UTC. The time part
  // may be omitted altogether, resulting in a date format. In such a case, the time part is
  // assumed to be 00:00:00Z (start of day, UTC).
  test: RegExp("^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:(?:t|T|[ \\t]+)([0-9]{1,2}):([0-9]{1,2}):([0-9]{1,2}(\\.[0-9]+)?)(?:[ \\t]*(Z|[-+][012]?[0-9](?::[0-9]{2})?))?)?$"),
  resolve(str4) {
    const match = str4.match(timestamp.test);
    if (!match)
      throw new Error("!!timestamp expects a date, starting with yyyy-mm-dd");
    const [, year, month, day3, hour, minute, second] = match.map(Number);
    const millisec = match[7] ? Number((match[7] + "00").substr(1, 3)) : 0;
    let date = Date.UTC(year, month - 1, day3, hour || 0, minute || 0, second || 0, millisec);
    const tz = match[8];
    if (tz && tz !== "Z") {
      let d = parseSexagesimal(tz, false);
      if (Math.abs(d) < 30)
        d *= 60;
      date -= 6e4 * d;
    }
    return new Date(date);
  },
  stringify: ({ value }) => value?.toISOString().replace(/(T00:00:00)?\.000Z$/, "") ?? ""
};

// node_modules/yaml/browser/dist/schema/yaml-1.1/schema.js
var schema3 = [
  map,
  seq,
  string,
  nullTag,
  trueTag,
  falseTag,
  intBin,
  intOct2,
  int2,
  intHex2,
  floatNaN2,
  floatExp2,
  float2,
  binary,
  merge,
  omap,
  pairs,
  set,
  intTime,
  floatTime,
  timestamp
];

// node_modules/yaml/browser/dist/schema/tags.js
var schemas = /* @__PURE__ */ new Map([
  ["core", schema],
  ["failsafe", [map, seq, string]],
  ["json", schema2],
  ["yaml11", schema3],
  ["yaml-1.1", schema3]
]);
var tagsByName = {
  binary,
  bool: boolTag,
  float,
  floatExp,
  floatNaN,
  floatTime,
  int,
  intHex,
  intOct,
  intTime,
  map,
  merge,
  null: nullTag,
  omap,
  pairs,
  seq,
  set,
  timestamp
};
var coreKnownTags = {
  "tag:yaml.org,2002:binary": binary,
  "tag:yaml.org,2002:merge": merge,
  "tag:yaml.org,2002:omap": omap,
  "tag:yaml.org,2002:pairs": pairs,
  "tag:yaml.org,2002:set": set,
  "tag:yaml.org,2002:timestamp": timestamp
};
function getTags(customTags, schemaName, addMergeTag) {
  const schemaTags = schemas.get(schemaName);
  if (schemaTags && !customTags) {
    return addMergeTag && !schemaTags.includes(merge) ? schemaTags.concat(merge) : schemaTags.slice();
  }
  let tags = schemaTags;
  if (!tags) {
    if (Array.isArray(customTags))
      tags = [];
    else {
      const keys = Array.from(schemas.keys()).filter((key) => key !== "yaml11").map((key) => JSON.stringify(key)).join(", ");
      throw new Error(`Unknown schema "${schemaName}"; use one of ${keys} or define customTags array`);
    }
  }
  if (Array.isArray(customTags)) {
    for (const tag of customTags)
      tags = tags.concat(tag);
  } else if (typeof customTags === "function") {
    tags = customTags(tags.slice());
  }
  if (addMergeTag)
    tags = tags.concat(merge);
  return tags.reduce((tags2, tag) => {
    const tagObj = typeof tag === "string" ? tagsByName[tag] : tag;
    if (!tagObj) {
      const tagName = JSON.stringify(tag);
      const keys = Object.keys(tagsByName).map((key) => JSON.stringify(key)).join(", ");
      throw new Error(`Unknown custom tag ${tagName}; use one of ${keys}`);
    }
    if (!tags2.includes(tagObj))
      tags2.push(tagObj);
    return tags2;
  }, []);
}

// node_modules/yaml/browser/dist/schema/Schema.js
var sortMapEntriesByKey = (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
var Schema = class _Schema {
  constructor({ compat, customTags, merge: merge2, resolveKnownTags, schema: schema4, sortMapEntries, toStringDefaults }) {
    this.compat = Array.isArray(compat) ? getTags(compat, "compat") : compat ? getTags(null, compat) : null;
    this.name = typeof schema4 === "string" && schema4 || "core";
    this.knownTags = resolveKnownTags ? coreKnownTags : {};
    this.tags = getTags(customTags, this.name, merge2);
    this.toStringOptions = toStringDefaults ?? null;
    Object.defineProperty(this, MAP, { value: map });
    Object.defineProperty(this, SCALAR, { value: string });
    Object.defineProperty(this, SEQ, { value: seq });
    this.sortMapEntries = typeof sortMapEntries === "function" ? sortMapEntries : sortMapEntries === true ? sortMapEntriesByKey : null;
  }
  clone() {
    const copy = Object.create(_Schema.prototype, Object.getOwnPropertyDescriptors(this));
    copy.tags = this.tags.slice();
    return copy;
  }
};

// node_modules/yaml/browser/dist/stringify/stringifyDocument.js
function stringifyDocument(doc, options) {
  const lines = [];
  let hasDirectives = options.directives === true;
  if (options.directives !== false && doc.directives) {
    const dir = doc.directives.toString(doc);
    if (dir) {
      lines.push(dir);
      hasDirectives = true;
    } else if (doc.directives.docStart)
      hasDirectives = true;
  }
  if (hasDirectives)
    lines.push("---");
  const ctx = createStringifyContext(doc, options);
  const { commentString } = ctx.options;
  if (doc.commentBefore) {
    if (lines.length !== 1)
      lines.unshift("");
    const cs = commentString(doc.commentBefore);
    lines.unshift(indentComment(cs, ""));
  }
  let chompKeep = false;
  let contentComment = null;
  if (doc.contents) {
    if (isNode(doc.contents)) {
      if (doc.contents.spaceBefore && hasDirectives)
        lines.push("");
      if (doc.contents.commentBefore) {
        const cs = commentString(doc.contents.commentBefore);
        lines.push(indentComment(cs, ""));
      }
      ctx.forceBlockIndent = !!doc.comment;
      contentComment = doc.contents.comment;
    }
    const onChompKeep = contentComment ? void 0 : () => chompKeep = true;
    let body = stringify(doc.contents, ctx, () => contentComment = null, onChompKeep);
    if (contentComment)
      body += lineComment(body, "", commentString(contentComment));
    if ((body[0] === "|" || body[0] === ">") && lines[lines.length - 1] === "---") {
      lines[lines.length - 1] = `--- ${body}`;
    } else
      lines.push(body);
  } else {
    lines.push(stringify(doc.contents, ctx));
  }
  if (doc.directives?.docEnd) {
    if (doc.comment) {
      const cs = commentString(doc.comment);
      if (cs.includes("\n")) {
        lines.push("...");
        lines.push(indentComment(cs, ""));
      } else {
        lines.push(`... ${cs}`);
      }
    } else {
      lines.push("...");
    }
  } else {
    let dc = doc.comment;
    if (dc && chompKeep)
      dc = dc.replace(/^\n+/, "");
    if (dc) {
      if ((!chompKeep || contentComment) && lines[lines.length - 1] !== "")
        lines.push("");
      lines.push(indentComment(commentString(dc), ""));
    }
  }
  return lines.join("\n") + "\n";
}

// node_modules/yaml/browser/dist/doc/Document.js
var Document = class _Document {
  constructor(value, replacer, options) {
    this.commentBefore = null;
    this.comment = null;
    this.errors = [];
    this.warnings = [];
    Object.defineProperty(this, NODE_TYPE, { value: DOC });
    let _replacer = null;
    if (typeof replacer === "function" || Array.isArray(replacer)) {
      _replacer = replacer;
    } else if (options === void 0 && replacer) {
      options = replacer;
      replacer = void 0;
    }
    const opt = Object.assign({
      intAsBigInt: false,
      keepSourceTokens: false,
      logLevel: "warn",
      prettyErrors: true,
      strict: true,
      stringKeys: false,
      uniqueKeys: true,
      version: "1.2"
    }, options);
    this.options = opt;
    let { version } = opt;
    if (options?._directives) {
      this.directives = options._directives.atDocument();
      if (this.directives.yaml.explicit)
        version = this.directives.yaml.version;
    } else
      this.directives = new Directives({ version });
    this.setSchema(version, options);
    this.contents = value === void 0 ? null : this.createNode(value, _replacer, options);
  }
  /**
   * Create a deep copy of this Document and its contents.
   *
   * Custom Node values that inherit from `Object` still refer to their original instances.
   */
  clone() {
    const copy = Object.create(_Document.prototype, {
      [NODE_TYPE]: { value: DOC }
    });
    copy.commentBefore = this.commentBefore;
    copy.comment = this.comment;
    copy.errors = this.errors.slice();
    copy.warnings = this.warnings.slice();
    copy.options = Object.assign({}, this.options);
    if (this.directives)
      copy.directives = this.directives.clone();
    copy.schema = this.schema.clone();
    copy.contents = isNode(this.contents) ? this.contents.clone(copy.schema) : this.contents;
    if (this.range)
      copy.range = this.range.slice();
    return copy;
  }
  /** Adds a value to the document. */
  add(value) {
    if (assertCollection(this.contents))
      this.contents.add(value);
  }
  /** Adds a value to the document. */
  addIn(path, value) {
    if (assertCollection(this.contents))
      this.contents.addIn(path, value);
  }
  /**
   * Create a new `Alias` node, ensuring that the target `node` has the required anchor.
   *
   * If `node` already has an anchor, `name` is ignored.
   * Otherwise, the `node.anchor` value will be set to `name`,
   * or if an anchor with that name is already present in the document,
   * `name` will be used as a prefix for a new unique anchor.
   * If `name` is undefined, the generated anchor will use 'a' as a prefix.
   */
  createAlias(node, name) {
    if (!node.anchor) {
      const prev = anchorNames(this);
      node.anchor = // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      !name || prev.has(name) ? findNewAnchor(name || "a", prev) : name;
    }
    return new Alias(node.anchor);
  }
  createNode(value, replacer, options) {
    let _replacer = void 0;
    if (typeof replacer === "function") {
      value = replacer.call({ "": value }, "", value);
      _replacer = replacer;
    } else if (Array.isArray(replacer)) {
      const keyToStr = (v) => typeof v === "number" || v instanceof String || v instanceof Number;
      const asStr = replacer.filter(keyToStr).map(String);
      if (asStr.length > 0)
        replacer = replacer.concat(asStr);
      _replacer = replacer;
    } else if (options === void 0 && replacer) {
      options = replacer;
      replacer = void 0;
    }
    const { aliasDuplicateObjects, anchorPrefix, flow, keepUndefined, onTagObj, tag } = options ?? {};
    const { onAnchor, setAnchors, sourceObjects } = createNodeAnchors(
      this,
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      anchorPrefix || "a"
    );
    const ctx = {
      aliasDuplicateObjects: aliasDuplicateObjects ?? true,
      keepUndefined: keepUndefined ?? false,
      onAnchor,
      onTagObj,
      replacer: _replacer,
      schema: this.schema,
      sourceObjects
    };
    const node = createNode(value, tag, ctx);
    if (flow && isCollection(node))
      node.flow = true;
    setAnchors();
    return node;
  }
  /**
   * Convert a key and a value into a `Pair` using the current schema,
   * recursively wrapping all values as `Scalar` or `Collection` nodes.
   */
  createPair(key, value, options = {}) {
    const k = this.createNode(key, null, options);
    const v = this.createNode(value, null, options);
    return new Pair(k, v);
  }
  /**
   * Removes a value from the document.
   * @returns `true` if the item was found and removed.
   */
  delete(key) {
    return assertCollection(this.contents) ? this.contents.delete(key) : false;
  }
  /**
   * Removes a value from the document.
   * @returns `true` if the item was found and removed.
   */
  deleteIn(path) {
    if (isEmptyPath(path)) {
      if (this.contents == null)
        return false;
      this.contents = null;
      return true;
    }
    return assertCollection(this.contents) ? this.contents.deleteIn(path) : false;
  }
  /**
   * Returns item at `key`, or `undefined` if not found. By default unwraps
   * scalar values from their surrounding node; to disable set `keepScalar` to
   * `true` (collections are always returned intact).
   */
  get(key, keepScalar) {
    return isCollection(this.contents) ? this.contents.get(key, keepScalar) : void 0;
  }
  /**
   * Returns item at `path`, or `undefined` if not found. By default unwraps
   * scalar values from their surrounding node; to disable set `keepScalar` to
   * `true` (collections are always returned intact).
   */
  getIn(path, keepScalar) {
    if (isEmptyPath(path))
      return !keepScalar && isScalar(this.contents) ? this.contents.value : this.contents;
    return isCollection(this.contents) ? this.contents.getIn(path, keepScalar) : void 0;
  }
  /**
   * Checks if the document includes a value with the key `key`.
   */
  has(key) {
    return isCollection(this.contents) ? this.contents.has(key) : false;
  }
  /**
   * Checks if the document includes a value at `path`.
   */
  hasIn(path) {
    if (isEmptyPath(path))
      return this.contents !== void 0;
    return isCollection(this.contents) ? this.contents.hasIn(path) : false;
  }
  /**
   * Sets a value in this document. For `!!set`, `value` needs to be a
   * boolean to add/remove the item from the set.
   */
  set(key, value) {
    if (this.contents == null) {
      this.contents = collectionFromPath(this.schema, [key], value);
    } else if (assertCollection(this.contents)) {
      this.contents.set(key, value);
    }
  }
  /**
   * Sets a value in this document. For `!!set`, `value` needs to be a
   * boolean to add/remove the item from the set.
   */
  setIn(path, value) {
    if (isEmptyPath(path)) {
      this.contents = value;
    } else if (this.contents == null) {
      this.contents = collectionFromPath(this.schema, Array.from(path), value);
    } else if (assertCollection(this.contents)) {
      this.contents.setIn(path, value);
    }
  }
  /**
   * Change the YAML version and schema used by the document.
   * A `null` version disables support for directives, explicit tags, anchors, and aliases.
   * It also requires the `schema` option to be given as a `Schema` instance value.
   *
   * Overrides all previously set schema options.
   */
  setSchema(version, options = {}) {
    if (typeof version === "number")
      version = String(version);
    let opt;
    switch (version) {
      case "1.1":
        if (this.directives)
          this.directives.yaml.version = "1.1";
        else
          this.directives = new Directives({ version: "1.1" });
        opt = { resolveKnownTags: false, schema: "yaml-1.1" };
        break;
      case "1.2":
      case "next":
        if (this.directives)
          this.directives.yaml.version = version;
        else
          this.directives = new Directives({ version });
        opt = { resolveKnownTags: true, schema: "core" };
        break;
      case null:
        if (this.directives)
          delete this.directives;
        opt = null;
        break;
      default: {
        const sv = JSON.stringify(version);
        throw new Error(`Expected '1.1', '1.2' or null as first argument, but found: ${sv}`);
      }
    }
    if (options.schema instanceof Object)
      this.schema = options.schema;
    else if (opt)
      this.schema = new Schema(Object.assign(opt, options));
    else
      throw new Error(`With a null YAML version, the { schema: Schema } option is required`);
  }
  // json & jsonArg are only used from toJSON()
  toJS({ json, jsonArg, mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
    const ctx = {
      anchors: /* @__PURE__ */ new Map(),
      doc: this,
      keep: !json,
      mapAsMap: mapAsMap === true,
      mapKeyWarned: false,
      maxAliasCount: typeof maxAliasCount === "number" ? maxAliasCount : 100
    };
    const res = toJS(this.contents, jsonArg ?? "", ctx);
    if (typeof onAnchor === "function")
      for (const { count: count2, res: res2 } of ctx.anchors.values())
        onAnchor(res2, count2);
    return typeof reviver === "function" ? applyReviver(reviver, { "": res }, "", res) : res;
  }
  /**
   * A JSON representation of the document `contents`.
   *
   * @param jsonArg Used by `JSON.stringify` to indicate the array index or
   *   property name.
   */
  toJSON(jsonArg, onAnchor) {
    return this.toJS({ json: true, jsonArg, mapAsMap: false, onAnchor });
  }
  /** A YAML representation of the document. */
  toString(options = {}) {
    if (this.errors.length > 0)
      throw new Error("Document with errors cannot be stringified");
    if ("indent" in options && (!Number.isInteger(options.indent) || Number(options.indent) <= 0)) {
      const s2 = JSON.stringify(options.indent);
      throw new Error(`"indent" option must be a positive integer, not ${s2}`);
    }
    return stringifyDocument(this, options);
  }
};
function assertCollection(contents) {
  if (isCollection(contents))
    return true;
  throw new Error("Expected a YAML collection as document contents");
}

// node_modules/yaml/browser/dist/errors.js
var YAMLError = class extends Error {
  constructor(name, pos, code, message) {
    super();
    this.name = name;
    this.code = code;
    this.message = message;
    this.pos = pos;
  }
};
var YAMLParseError = class extends YAMLError {
  constructor(pos, code, message) {
    super("YAMLParseError", pos, code, message);
  }
};
var YAMLWarning = class extends YAMLError {
  constructor(pos, code, message) {
    super("YAMLWarning", pos, code, message);
  }
};
var prettifyError = (src, lc2) => (error) => {
  if (error.pos[0] === -1)
    return;
  error.linePos = error.pos.map((pos) => lc2.linePos(pos));
  const { line, col } = error.linePos[0];
  error.message += ` at line ${line}, column ${col}`;
  let ci = col - 1;
  let lineStr = src.substring(lc2.lineStarts[line - 1], lc2.lineStarts[line]).replace(/[\n\r]+$/, "");
  if (ci >= 60 && lineStr.length > 80) {
    const trimStart = Math.min(ci - 39, lineStr.length - 79);
    lineStr = "\u2026" + lineStr.substring(trimStart);
    ci -= trimStart - 1;
  }
  if (lineStr.length > 80)
    lineStr = lineStr.substring(0, 79) + "\u2026";
  if (line > 1 && /^ *$/.test(lineStr.substring(0, ci))) {
    let prev = src.substring(lc2.lineStarts[line - 2], lc2.lineStarts[line - 1]);
    if (prev.length > 80)
      prev = prev.substring(0, 79) + "\u2026\n";
    lineStr = prev + lineStr;
  }
  if (/[^ ]/.test(lineStr)) {
    let count2 = 1;
    const end = error.linePos[1];
    if (end?.line === line && end.col > col) {
      count2 = Math.max(1, Math.min(end.col - col, 80 - ci));
    }
    const pointer = " ".repeat(ci) + "^".repeat(count2);
    error.message += `:

${lineStr}
${pointer}
`;
  }
};

// node_modules/yaml/browser/dist/compose/resolve-props.js
function resolveProps(tokens, { flow, indicator, next, offset, onError, parentIndent, startOnNewline }) {
  let spaceBefore = false;
  let atNewline = startOnNewline;
  let hasSpace = startOnNewline;
  let comment = "";
  let commentSep = "";
  let hasNewline = false;
  let reqSpace = false;
  let tab2 = null;
  let anchor = null;
  let tag = null;
  let newlineAfterProp = null;
  let comma = null;
  let found = null;
  let start = null;
  for (const token of tokens) {
    if (reqSpace) {
      if (token.type !== "space" && token.type !== "newline" && token.type !== "comma")
        onError(token.offset, "MISSING_CHAR", "Tags and anchors must be separated from the next token by white space");
      reqSpace = false;
    }
    if (tab2) {
      if (atNewline && token.type !== "comment" && token.type !== "newline") {
        onError(tab2, "TAB_AS_INDENT", "Tabs are not allowed as indentation");
      }
      tab2 = null;
    }
    switch (token.type) {
      case "space":
        if (!flow && (indicator !== "doc-start" || next?.type !== "flow-collection") && token.source.includes("	")) {
          tab2 = token;
        }
        hasSpace = true;
        break;
      case "comment": {
        if (!hasSpace)
          onError(token, "MISSING_CHAR", "Comments must be separated from other tokens by white space characters");
        const cb = token.source.substring(1) || " ";
        if (!comment)
          comment = cb;
        else
          comment += commentSep + cb;
        commentSep = "";
        atNewline = false;
        break;
      }
      case "newline":
        if (atNewline) {
          if (comment)
            comment += token.source;
          else if (!found || indicator !== "seq-item-ind")
            spaceBefore = true;
        } else
          commentSep += token.source;
        atNewline = true;
        hasNewline = true;
        if (anchor || tag)
          newlineAfterProp = token;
        hasSpace = true;
        break;
      case "anchor":
        if (anchor)
          onError(token, "MULTIPLE_ANCHORS", "A node can have at most one anchor");
        if (token.source.endsWith(":"))
          onError(token.offset + token.source.length - 1, "BAD_ALIAS", "Anchor ending in : is ambiguous", true);
        anchor = token;
        start ?? (start = token.offset);
        atNewline = false;
        hasSpace = false;
        reqSpace = true;
        break;
      case "tag": {
        if (tag)
          onError(token, "MULTIPLE_TAGS", "A node can have at most one tag");
        tag = token;
        start ?? (start = token.offset);
        atNewline = false;
        hasSpace = false;
        reqSpace = true;
        break;
      }
      case indicator:
        if (anchor || tag)
          onError(token, "BAD_PROP_ORDER", `Anchors and tags must be after the ${token.source} indicator`);
        if (found)
          onError(token, "UNEXPECTED_TOKEN", `Unexpected ${token.source} in ${flow ?? "collection"}`);
        found = token;
        atNewline = indicator === "seq-item-ind" || indicator === "explicit-key-ind";
        hasSpace = false;
        break;
      case "comma":
        if (flow) {
          if (comma)
            onError(token, "UNEXPECTED_TOKEN", `Unexpected , in ${flow}`);
          comma = token;
          atNewline = false;
          hasSpace = false;
          break;
        }
      // else fallthrough
      default:
        onError(token, "UNEXPECTED_TOKEN", `Unexpected ${token.type} token`);
        atNewline = false;
        hasSpace = false;
    }
  }
  const last = tokens[tokens.length - 1];
  const end = last ? last.offset + last.source.length : offset;
  if (reqSpace && next && next.type !== "space" && next.type !== "newline" && next.type !== "comma" && (next.type !== "scalar" || next.source !== "")) {
    onError(next.offset, "MISSING_CHAR", "Tags and anchors must be separated from the next token by white space");
  }
  if (tab2 && (atNewline && tab2.indent <= parentIndent || next?.type === "block-map" || next?.type === "block-seq"))
    onError(tab2, "TAB_AS_INDENT", "Tabs are not allowed as indentation");
  return {
    comma,
    found,
    spaceBefore,
    comment,
    hasNewline,
    anchor,
    tag,
    newlineAfterProp,
    end,
    start: start ?? end
  };
}

// node_modules/yaml/browser/dist/compose/util-contains-newline.js
function containsNewline(key) {
  if (!key)
    return null;
  switch (key.type) {
    case "alias":
    case "scalar":
    case "double-quoted-scalar":
    case "single-quoted-scalar":
      if (key.source.includes("\n"))
        return true;
      if (key.end) {
        for (const st of key.end)
          if (st.type === "newline")
            return true;
      }
      return false;
    case "flow-collection":
      for (const it of key.items) {
        for (const st of it.start)
          if (st.type === "newline")
            return true;
        if (it.sep) {
          for (const st of it.sep)
            if (st.type === "newline")
              return true;
        }
        if (containsNewline(it.key) || containsNewline(it.value))
          return true;
      }
      return false;
    default:
      return true;
  }
}

// node_modules/yaml/browser/dist/compose/util-flow-indent-check.js
function flowIndentCheck(indent, fc, onError) {
  if (fc?.type === "flow-collection") {
    const end = fc.end[0];
    if (end.indent === indent && (end.source === "]" || end.source === "}") && containsNewline(fc)) {
      const msg = "Flow end indicator should be more indented than parent";
      onError(end, "BAD_INDENT", msg, true);
    }
  }
}

// node_modules/yaml/browser/dist/compose/util-map-includes.js
function mapIncludes(ctx, items, search) {
  const { uniqueKeys } = ctx.options;
  if (uniqueKeys === false)
    return false;
  const isEqual = typeof uniqueKeys === "function" ? uniqueKeys : (a, b) => a === b || isScalar(a) && isScalar(b) && a.value === b.value;
  return items.some((pair) => isEqual(pair.key, search));
}

// node_modules/yaml/browser/dist/compose/resolve-block-map.js
var startColMsg = "All mapping items must start at the same column";
function resolveBlockMap({ composeNode: composeNode2, composeEmptyNode: composeEmptyNode2 }, ctx, bm, onError, tag) {
  const NodeClass = tag?.nodeClass ?? YAMLMap;
  const map2 = new NodeClass(ctx.schema);
  if (ctx.atRoot)
    ctx.atRoot = false;
  let offset = bm.offset;
  let commentEnd = null;
  for (const collItem of bm.items) {
    const { start, key, sep, value } = collItem;
    const keyProps = resolveProps(start, {
      indicator: "explicit-key-ind",
      next: key ?? sep?.[0],
      offset,
      onError,
      parentIndent: bm.indent,
      startOnNewline: true
    });
    const implicitKey = !keyProps.found;
    if (implicitKey) {
      if (key) {
        if (key.type === "block-seq")
          onError(offset, "BLOCK_AS_IMPLICIT_KEY", "A block sequence may not be used as an implicit map key");
        else if ("indent" in key && key.indent !== bm.indent)
          onError(offset, "BAD_INDENT", startColMsg);
      }
      if (!keyProps.anchor && !keyProps.tag && !sep) {
        commentEnd = keyProps.end;
        if (keyProps.comment) {
          if (map2.comment)
            map2.comment += "\n" + keyProps.comment;
          else
            map2.comment = keyProps.comment;
        }
        continue;
      }
      if (keyProps.newlineAfterProp || containsNewline(key)) {
        onError(key ?? start[start.length - 1], "MULTILINE_IMPLICIT_KEY", "Implicit keys need to be on a single line");
      }
    } else if (keyProps.found?.indent !== bm.indent) {
      onError(offset, "BAD_INDENT", startColMsg);
    }
    ctx.atKey = true;
    const keyStart = keyProps.end;
    const keyNode = key ? composeNode2(ctx, key, keyProps, onError) : composeEmptyNode2(ctx, keyStart, start, null, keyProps, onError);
    if (ctx.schema.compat)
      flowIndentCheck(bm.indent, key, onError);
    ctx.atKey = false;
    if (mapIncludes(ctx, map2.items, keyNode))
      onError(keyStart, "DUPLICATE_KEY", "Map keys must be unique");
    const valueProps = resolveProps(sep ?? [], {
      indicator: "map-value-ind",
      next: value,
      offset: keyNode.range[2],
      onError,
      parentIndent: bm.indent,
      startOnNewline: !key || key.type === "block-scalar"
    });
    offset = valueProps.end;
    if (valueProps.found) {
      if (implicitKey) {
        if (value?.type === "block-map" && !valueProps.hasNewline)
          onError(offset, "BLOCK_AS_IMPLICIT_KEY", "Nested mappings are not allowed in compact mappings");
        if (ctx.options.strict && keyProps.start < valueProps.found.offset - 1024)
          onError(keyNode.range, "KEY_OVER_1024_CHARS", "The : indicator must be at most 1024 chars after the start of an implicit block mapping key");
      }
      const valueNode = value ? composeNode2(ctx, value, valueProps, onError) : composeEmptyNode2(ctx, offset, sep, null, valueProps, onError);
      if (ctx.schema.compat)
        flowIndentCheck(bm.indent, value, onError);
      offset = valueNode.range[2];
      const pair = new Pair(keyNode, valueNode);
      if (ctx.options.keepSourceTokens)
        pair.srcToken = collItem;
      map2.items.push(pair);
    } else {
      if (implicitKey)
        onError(keyNode.range, "MISSING_CHAR", "Implicit map keys need to be followed by map values");
      if (valueProps.comment) {
        if (keyNode.comment)
          keyNode.comment += "\n" + valueProps.comment;
        else
          keyNode.comment = valueProps.comment;
      }
      const pair = new Pair(keyNode);
      if (ctx.options.keepSourceTokens)
        pair.srcToken = collItem;
      map2.items.push(pair);
    }
  }
  if (commentEnd && commentEnd < offset)
    onError(commentEnd, "IMPOSSIBLE", "Map comment with trailing content");
  map2.range = [bm.offset, offset, commentEnd ?? offset];
  return map2;
}

// node_modules/yaml/browser/dist/compose/resolve-block-seq.js
function resolveBlockSeq({ composeNode: composeNode2, composeEmptyNode: composeEmptyNode2 }, ctx, bs, onError, tag) {
  const NodeClass = tag?.nodeClass ?? YAMLSeq;
  const seq2 = new NodeClass(ctx.schema);
  if (ctx.atRoot)
    ctx.atRoot = false;
  if (ctx.atKey)
    ctx.atKey = false;
  let offset = bs.offset;
  let commentEnd = null;
  for (const { start, value } of bs.items) {
    const props = resolveProps(start, {
      indicator: "seq-item-ind",
      next: value,
      offset,
      onError,
      parentIndent: bs.indent,
      startOnNewline: true
    });
    if (!props.found) {
      if (props.anchor || props.tag || value) {
        if (value?.type === "block-seq")
          onError(props.end, "BAD_INDENT", "All sequence items must start at the same column");
        else
          onError(offset, "MISSING_CHAR", "Sequence item without - indicator");
      } else {
        commentEnd = props.end;
        if (props.comment)
          seq2.comment = props.comment;
        continue;
      }
    }
    const node = value ? composeNode2(ctx, value, props, onError) : composeEmptyNode2(ctx, props.end, start, null, props, onError);
    if (ctx.schema.compat)
      flowIndentCheck(bs.indent, value, onError);
    offset = node.range[2];
    seq2.items.push(node);
  }
  seq2.range = [bs.offset, offset, commentEnd ?? offset];
  return seq2;
}

// node_modules/yaml/browser/dist/compose/resolve-end.js
function resolveEnd(end, offset, reqSpace, onError) {
  let comment = "";
  if (end) {
    let hasSpace = false;
    let sep = "";
    for (const token of end) {
      const { source, type } = token;
      switch (type) {
        case "space":
          hasSpace = true;
          break;
        case "comment": {
          if (reqSpace && !hasSpace)
            onError(token, "MISSING_CHAR", "Comments must be separated from other tokens by white space characters");
          const cb = source.substring(1) || " ";
          if (!comment)
            comment = cb;
          else
            comment += sep + cb;
          sep = "";
          break;
        }
        case "newline":
          if (comment)
            sep += source;
          hasSpace = true;
          break;
        default:
          onError(token, "UNEXPECTED_TOKEN", `Unexpected ${type} at node end`);
      }
      offset += source.length;
    }
  }
  return { comment, offset };
}

// node_modules/yaml/browser/dist/compose/resolve-flow-collection.js
var blockMsg = "Block collections are not allowed within flow collections";
var isBlock = (token) => token && (token.type === "block-map" || token.type === "block-seq");
function resolveFlowCollection({ composeNode: composeNode2, composeEmptyNode: composeEmptyNode2 }, ctx, fc, onError, tag) {
  const isMap2 = fc.start.source === "{";
  const fcName = isMap2 ? "flow map" : "flow sequence";
  const NodeClass = tag?.nodeClass ?? (isMap2 ? YAMLMap : YAMLSeq);
  const coll = new NodeClass(ctx.schema);
  coll.flow = true;
  const atRoot = ctx.atRoot;
  if (atRoot)
    ctx.atRoot = false;
  if (ctx.atKey)
    ctx.atKey = false;
  let offset = fc.offset + fc.start.source.length;
  for (let i = 0; i < fc.items.length; ++i) {
    const collItem = fc.items[i];
    const { start, key, sep, value } = collItem;
    const props = resolveProps(start, {
      flow: fcName,
      indicator: "explicit-key-ind",
      next: key ?? sep?.[0],
      offset,
      onError,
      parentIndent: fc.indent,
      startOnNewline: false
    });
    if (!props.found) {
      if (!props.anchor && !props.tag && !sep && !value) {
        if (i === 0 && props.comma)
          onError(props.comma, "UNEXPECTED_TOKEN", `Unexpected , in ${fcName}`);
        else if (i < fc.items.length - 1)
          onError(props.start, "UNEXPECTED_TOKEN", `Unexpected empty item in ${fcName}`);
        if (props.comment) {
          if (coll.comment)
            coll.comment += "\n" + props.comment;
          else
            coll.comment = props.comment;
        }
        offset = props.end;
        continue;
      }
      if (!isMap2 && ctx.options.strict && containsNewline(key))
        onError(
          key,
          // checked by containsNewline()
          "MULTILINE_IMPLICIT_KEY",
          "Implicit keys of flow sequence pairs need to be on a single line"
        );
    }
    if (i === 0) {
      if (props.comma)
        onError(props.comma, "UNEXPECTED_TOKEN", `Unexpected , in ${fcName}`);
    } else {
      if (!props.comma)
        onError(props.start, "MISSING_CHAR", `Missing , between ${fcName} items`);
      if (props.comment) {
        let prevItemComment = "";
        loop: for (const st of start) {
          switch (st.type) {
            case "comma":
            case "space":
              break;
            case "comment":
              prevItemComment = st.source.substring(1);
              break loop;
            default:
              break loop;
          }
        }
        if (prevItemComment) {
          let prev = coll.items[coll.items.length - 1];
          if (isPair(prev))
            prev = prev.value ?? prev.key;
          if (prev.comment)
            prev.comment += "\n" + prevItemComment;
          else
            prev.comment = prevItemComment;
          props.comment = props.comment.substring(prevItemComment.length + 1);
        }
      }
    }
    if (!isMap2 && !sep && !props.found) {
      const valueNode = value ? composeNode2(ctx, value, props, onError) : composeEmptyNode2(ctx, props.end, sep, null, props, onError);
      coll.items.push(valueNode);
      offset = valueNode.range[2];
      if (isBlock(value))
        onError(valueNode.range, "BLOCK_IN_FLOW", blockMsg);
    } else {
      ctx.atKey = true;
      const keyStart = props.end;
      const keyNode = key ? composeNode2(ctx, key, props, onError) : composeEmptyNode2(ctx, keyStart, start, null, props, onError);
      if (isBlock(key))
        onError(keyNode.range, "BLOCK_IN_FLOW", blockMsg);
      ctx.atKey = false;
      const valueProps = resolveProps(sep ?? [], {
        flow: fcName,
        indicator: "map-value-ind",
        next: value,
        offset: keyNode.range[2],
        onError,
        parentIndent: fc.indent,
        startOnNewline: false
      });
      if (valueProps.found) {
        if (!isMap2 && !props.found && ctx.options.strict) {
          if (sep)
            for (const st of sep) {
              if (st === valueProps.found)
                break;
              if (st.type === "newline") {
                onError(st, "MULTILINE_IMPLICIT_KEY", "Implicit keys of flow sequence pairs need to be on a single line");
                break;
              }
            }
          if (props.start < valueProps.found.offset - 1024)
            onError(valueProps.found, "KEY_OVER_1024_CHARS", "The : indicator must be at most 1024 chars after the start of an implicit flow sequence key");
        }
      } else if (value) {
        if ("source" in value && value.source?.[0] === ":")
          onError(value, "MISSING_CHAR", `Missing space after : in ${fcName}`);
        else
          onError(valueProps.start, "MISSING_CHAR", `Missing , or : between ${fcName} items`);
      }
      const valueNode = value ? composeNode2(ctx, value, valueProps, onError) : valueProps.found ? composeEmptyNode2(ctx, valueProps.end, sep, null, valueProps, onError) : null;
      if (valueNode) {
        if (isBlock(value))
          onError(valueNode.range, "BLOCK_IN_FLOW", blockMsg);
      } else if (valueProps.comment) {
        if (keyNode.comment)
          keyNode.comment += "\n" + valueProps.comment;
        else
          keyNode.comment = valueProps.comment;
      }
      const pair = new Pair(keyNode, valueNode);
      if (ctx.options.keepSourceTokens)
        pair.srcToken = collItem;
      if (isMap2) {
        const map2 = coll;
        if (mapIncludes(ctx, map2.items, keyNode))
          onError(keyStart, "DUPLICATE_KEY", "Map keys must be unique");
        map2.items.push(pair);
      } else {
        const map2 = new YAMLMap(ctx.schema);
        map2.flow = true;
        map2.items.push(pair);
        const endRange = (valueNode ?? keyNode).range;
        map2.range = [keyNode.range[0], endRange[1], endRange[2]];
        coll.items.push(map2);
      }
      offset = valueNode ? valueNode.range[2] : valueProps.end;
    }
  }
  const expectedEnd = isMap2 ? "}" : "]";
  const [ce, ...ee] = fc.end;
  let cePos = offset;
  if (ce?.source === expectedEnd)
    cePos = ce.offset + ce.source.length;
  else {
    const name = fcName[0].toUpperCase() + fcName.substring(1);
    const msg = atRoot ? `${name} must end with a ${expectedEnd}` : `${name} in block collection must be sufficiently indented and end with a ${expectedEnd}`;
    onError(offset, atRoot ? "MISSING_CHAR" : "BAD_INDENT", msg);
    if (ce && ce.source.length !== 1)
      ee.unshift(ce);
  }
  if (ee.length > 0) {
    const end = resolveEnd(ee, cePos, ctx.options.strict, onError);
    if (end.comment) {
      if (coll.comment)
        coll.comment += "\n" + end.comment;
      else
        coll.comment = end.comment;
    }
    coll.range = [fc.offset, cePos, end.offset];
  } else {
    coll.range = [fc.offset, cePos, cePos];
  }
  return coll;
}

// node_modules/yaml/browser/dist/compose/compose-collection.js
function resolveCollection(CN2, ctx, token, onError, tagName, tag) {
  const coll = token.type === "block-map" ? resolveBlockMap(CN2, ctx, token, onError, tag) : token.type === "block-seq" ? resolveBlockSeq(CN2, ctx, token, onError, tag) : resolveFlowCollection(CN2, ctx, token, onError, tag);
  const Coll = coll.constructor;
  if (tagName === "!" || tagName === Coll.tagName) {
    coll.tag = Coll.tagName;
    return coll;
  }
  if (tagName)
    coll.tag = tagName;
  return coll;
}
function composeCollection(CN2, ctx, token, props, onError) {
  const tagToken = props.tag;
  const tagName = !tagToken ? null : ctx.directives.tagName(tagToken.source, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg));
  if (token.type === "block-seq") {
    const { anchor, newlineAfterProp: nl } = props;
    const lastProp = anchor && tagToken ? anchor.offset > tagToken.offset ? anchor : tagToken : anchor ?? tagToken;
    if (lastProp && (!nl || nl.offset < lastProp.offset)) {
      const message = "Missing newline after block sequence props";
      onError(lastProp, "MISSING_CHAR", message);
    }
  }
  const expType = token.type === "block-map" ? "map" : token.type === "block-seq" ? "seq" : token.start.source === "{" ? "map" : "seq";
  if (!tagToken || !tagName || tagName === "!" || tagName === YAMLMap.tagName && expType === "map" || tagName === YAMLSeq.tagName && expType === "seq") {
    return resolveCollection(CN2, ctx, token, onError, tagName);
  }
  let tag = ctx.schema.tags.find((t) => t.tag === tagName && t.collection === expType);
  if (!tag) {
    const kt = ctx.schema.knownTags[tagName];
    if (kt?.collection === expType) {
      ctx.schema.tags.push(Object.assign({}, kt, { default: false }));
      tag = kt;
    } else {
      if (kt) {
        onError(tagToken, "BAD_COLLECTION_TYPE", `${kt.tag} used for ${expType} collection, but expects ${kt.collection ?? "scalar"}`, true);
      } else {
        onError(tagToken, "TAG_RESOLVE_FAILED", `Unresolved tag: ${tagName}`, true);
      }
      return resolveCollection(CN2, ctx, token, onError, tagName);
    }
  }
  const coll = resolveCollection(CN2, ctx, token, onError, tagName, tag);
  const res = tag.resolve?.(coll, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg), ctx.options) ?? coll;
  const node = isNode(res) ? res : new Scalar(res);
  node.range = coll.range;
  node.tag = tagName;
  if (tag?.format)
    node.format = tag.format;
  return node;
}

// node_modules/yaml/browser/dist/compose/resolve-block-scalar.js
function resolveBlockScalar(ctx, scalar, onError) {
  const start = scalar.offset;
  const header = parseBlockScalarHeader(scalar, ctx.options.strict, onError);
  if (!header)
    return { value: "", type: null, comment: "", range: [start, start, start] };
  const type = header.mode === ">" ? Scalar.BLOCK_FOLDED : Scalar.BLOCK_LITERAL;
  const lines = scalar.source ? splitLines(scalar.source) : [];
  let chompStart = lines.length;
  for (let i = lines.length - 1; i >= 0; --i) {
    const content = lines[i][1];
    if (content === "" || content === "\r")
      chompStart = i;
    else
      break;
  }
  if (chompStart === 0) {
    const value2 = header.chomp === "+" && lines.length > 0 ? "\n".repeat(Math.max(1, lines.length - 1)) : "";
    let end2 = start + header.length;
    if (scalar.source)
      end2 += scalar.source.length;
    return { value: value2, type, comment: header.comment, range: [start, end2, end2] };
  }
  let trimIndent = scalar.indent + header.indent;
  let offset = scalar.offset + header.length;
  let contentStart = 0;
  for (let i = 0; i < chompStart; ++i) {
    const [indent, content] = lines[i];
    if (content === "" || content === "\r") {
      if (header.indent === 0 && indent.length > trimIndent)
        trimIndent = indent.length;
    } else {
      if (indent.length < trimIndent) {
        const message = "Block scalars with more-indented leading empty lines must use an explicit indentation indicator";
        onError(offset + indent.length, "MISSING_CHAR", message);
      }
      if (header.indent === 0)
        trimIndent = indent.length;
      contentStart = i;
      if (trimIndent === 0 && !ctx.atRoot) {
        const message = "Block scalar values in collections must be indented";
        onError(offset, "BAD_INDENT", message);
      }
      break;
    }
    offset += indent.length + content.length + 1;
  }
  for (let i = lines.length - 1; i >= chompStart; --i) {
    if (lines[i][0].length > trimIndent)
      chompStart = i + 1;
  }
  let value = "";
  let sep = "";
  let prevMoreIndented = false;
  for (let i = 0; i < contentStart; ++i)
    value += lines[i][0].slice(trimIndent) + "\n";
  for (let i = contentStart; i < chompStart; ++i) {
    let [indent, content] = lines[i];
    offset += indent.length + content.length + 1;
    const crlf = content[content.length - 1] === "\r";
    if (crlf)
      content = content.slice(0, -1);
    if (content && indent.length < trimIndent) {
      const src = header.indent ? "explicit indentation indicator" : "first line";
      const message = `Block scalar lines must not be less indented than their ${src}`;
      onError(offset - content.length - (crlf ? 2 : 1), "BAD_INDENT", message);
      indent = "";
    }
    if (type === Scalar.BLOCK_LITERAL) {
      value += sep + indent.slice(trimIndent) + content;
      sep = "\n";
    } else if (indent.length > trimIndent || content[0] === "	") {
      if (sep === " ")
        sep = "\n";
      else if (!prevMoreIndented && sep === "\n")
        sep = "\n\n";
      value += sep + indent.slice(trimIndent) + content;
      sep = "\n";
      prevMoreIndented = true;
    } else if (content === "") {
      if (sep === "\n")
        value += "\n";
      else
        sep = "\n";
    } else {
      value += sep + content;
      sep = " ";
      prevMoreIndented = false;
    }
  }
  switch (header.chomp) {
    case "-":
      break;
    case "+":
      for (let i = chompStart; i < lines.length; ++i)
        value += "\n" + lines[i][0].slice(trimIndent);
      if (value[value.length - 1] !== "\n")
        value += "\n";
      break;
    default:
      value += "\n";
  }
  const end = start + header.length + scalar.source.length;
  return { value, type, comment: header.comment, range: [start, end, end] };
}
function parseBlockScalarHeader({ offset, props }, strict, onError) {
  if (props[0].type !== "block-scalar-header") {
    onError(props[0], "IMPOSSIBLE", "Block scalar header not found");
    return null;
  }
  const { source } = props[0];
  const mode = source[0];
  let indent = 0;
  let chomp = "";
  let error = -1;
  for (let i = 1; i < source.length; ++i) {
    const ch = source[i];
    if (!chomp && (ch === "-" || ch === "+"))
      chomp = ch;
    else {
      const n = Number(ch);
      if (!indent && n)
        indent = n;
      else if (error === -1)
        error = offset + i;
    }
  }
  if (error !== -1)
    onError(error, "UNEXPECTED_TOKEN", `Block scalar header includes extra characters: ${source}`);
  let hasSpace = false;
  let comment = "";
  let length = source.length;
  for (let i = 1; i < props.length; ++i) {
    const token = props[i];
    switch (token.type) {
      case "space":
        hasSpace = true;
      // fallthrough
      case "newline":
        length += token.source.length;
        break;
      case "comment":
        if (strict && !hasSpace) {
          const message = "Comments must be separated from other tokens by white space characters";
          onError(token, "MISSING_CHAR", message);
        }
        length += token.source.length;
        comment = token.source.substring(1);
        break;
      case "error":
        onError(token, "UNEXPECTED_TOKEN", token.message);
        length += token.source.length;
        break;
      /* istanbul ignore next should not happen */
      default: {
        const message = `Unexpected token in block scalar header: ${token.type}`;
        onError(token, "UNEXPECTED_TOKEN", message);
        const ts = token.source;
        if (ts && typeof ts === "string")
          length += ts.length;
      }
    }
  }
  return { mode, indent, chomp, comment, length };
}
function splitLines(source) {
  const split = source.split(/\n( *)/);
  const first = split[0];
  const m = first.match(/^( *)/);
  const line0 = m?.[1] ? [m[1], first.slice(m[1].length)] : ["", first];
  const lines = [line0];
  for (let i = 1; i < split.length; i += 2)
    lines.push([split[i], split[i + 1]]);
  return lines;
}

// node_modules/yaml/browser/dist/compose/resolve-flow-scalar.js
function resolveFlowScalar(scalar, strict, onError) {
  const { offset, type, source, end } = scalar;
  let _type;
  let value;
  const _onError = (rel, code, msg) => onError(offset + rel, code, msg);
  switch (type) {
    case "scalar":
      _type = Scalar.PLAIN;
      value = plainValue(source, _onError);
      break;
    case "single-quoted-scalar":
      _type = Scalar.QUOTE_SINGLE;
      value = singleQuotedValue(source, _onError);
      break;
    case "double-quoted-scalar":
      _type = Scalar.QUOTE_DOUBLE;
      value = doubleQuotedValue(source, _onError);
      break;
    /* istanbul ignore next should not happen */
    default:
      onError(scalar, "UNEXPECTED_TOKEN", `Expected a flow scalar value, but found: ${type}`);
      return {
        value: "",
        type: null,
        comment: "",
        range: [offset, offset + source.length, offset + source.length]
      };
  }
  const valueEnd = offset + source.length;
  const re = resolveEnd(end, valueEnd, strict, onError);
  return {
    value,
    type: _type,
    comment: re.comment,
    range: [offset, valueEnd, re.offset]
  };
}
function plainValue(source, onError) {
  let badChar = "";
  switch (source[0]) {
    /* istanbul ignore next should not happen */
    case "	":
      badChar = "a tab character";
      break;
    case ",":
      badChar = "flow indicator character ,";
      break;
    case "%":
      badChar = "directive indicator character %";
      break;
    case "|":
    case ">": {
      badChar = `block scalar indicator ${source[0]}`;
      break;
    }
    case "@":
    case "`": {
      badChar = `reserved character ${source[0]}`;
      break;
    }
  }
  if (badChar)
    onError(0, "BAD_SCALAR_START", `Plain value cannot start with ${badChar}`);
  return foldLines(source);
}
function singleQuotedValue(source, onError) {
  if (source[source.length - 1] !== "'" || source.length === 1)
    onError(source.length, "MISSING_CHAR", "Missing closing 'quote");
  return foldLines(source.slice(1, -1)).replace(/''/g, "'");
}
function foldLines(source) {
  let first, line;
  try {
    first = new RegExp("(.*?)(?<![ 	])[ 	]*\r?\n", "sy");
    line = new RegExp("[ 	]*(.*?)(?:(?<![ 	])[ 	]*)?\r?\n", "sy");
  } catch {
    first = /(.*?)[ \t]*\r?\n/sy;
    line = /[ \t]*(.*?)[ \t]*\r?\n/sy;
  }
  let match = first.exec(source);
  if (!match)
    return source;
  let res = match[1];
  let sep = " ";
  let pos = first.lastIndex;
  line.lastIndex = pos;
  while (match = line.exec(source)) {
    if (match[1] === "") {
      if (sep === "\n")
        res += sep;
      else
        sep = "\n";
    } else {
      res += sep + match[1];
      sep = " ";
    }
    pos = line.lastIndex;
  }
  const last = /[ \t]*(.*)/sy;
  last.lastIndex = pos;
  match = last.exec(source);
  return res + sep + (match?.[1] ?? "");
}
function doubleQuotedValue(source, onError) {
  let res = "";
  for (let i = 1; i < source.length - 1; ++i) {
    const ch = source[i];
    if (ch === "\r" && source[i + 1] === "\n")
      continue;
    if (ch === "\n") {
      const { fold, offset } = foldNewline(source, i);
      res += fold;
      i = offset;
    } else if (ch === "\\") {
      let next = source[++i];
      const cc = escapeCodes[next];
      if (cc)
        res += cc;
      else if (next === "\n") {
        next = source[i + 1];
        while (next === " " || next === "	")
          next = source[++i + 1];
      } else if (next === "\r" && source[i + 1] === "\n") {
        next = source[++i + 1];
        while (next === " " || next === "	")
          next = source[++i + 1];
      } else if (next === "x" || next === "u" || next === "U") {
        const length = next === "x" ? 2 : next === "u" ? 4 : 8;
        res += parseCharCode(source, i + 1, length, onError);
        i += length;
      } else {
        const raw = source.substr(i - 1, 2);
        onError(i - 1, "BAD_DQ_ESCAPE", `Invalid escape sequence ${raw}`);
        res += raw;
      }
    } else if (ch === " " || ch === "	") {
      const wsStart = i;
      let next = source[i + 1];
      while (next === " " || next === "	")
        next = source[++i + 1];
      if (next !== "\n" && !(next === "\r" && source[i + 2] === "\n"))
        res += i > wsStart ? source.slice(wsStart, i + 1) : ch;
    } else {
      res += ch;
    }
  }
  if (source[source.length - 1] !== '"' || source.length === 1)
    onError(source.length, "MISSING_CHAR", 'Missing closing "quote');
  return res;
}
function foldNewline(source, offset) {
  let fold = "";
  let ch = source[offset + 1];
  while (ch === " " || ch === "	" || ch === "\n" || ch === "\r") {
    if (ch === "\r" && source[offset + 2] !== "\n")
      break;
    if (ch === "\n")
      fold += "\n";
    offset += 1;
    ch = source[offset + 1];
  }
  if (!fold)
    fold = " ";
  return { fold, offset };
}
var escapeCodes = {
  "0": "\0",
  // null character
  a: "\x07",
  // bell character
  b: "\b",
  // backspace
  e: "\x1B",
  // escape character
  f: "\f",
  // form feed
  n: "\n",
  // line feed
  r: "\r",
  // carriage return
  t: "	",
  // horizontal tab
  v: "\v",
  // vertical tab
  N: "\x85",
  // Unicode next line
  _: "\xA0",
  // Unicode non-breaking space
  L: "\u2028",
  // Unicode line separator
  P: "\u2029",
  // Unicode paragraph separator
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  "	": "	"
};
function parseCharCode(source, offset, length, onError) {
  const cc = source.substr(offset, length);
  const ok = cc.length === length && /^[0-9a-fA-F]+$/.test(cc);
  const code = ok ? parseInt(cc, 16) : NaN;
  try {
    return String.fromCodePoint(code);
  } catch {
    const raw = source.substr(offset - 2, length + 2);
    onError(offset - 2, "BAD_DQ_ESCAPE", `Invalid escape sequence ${raw}`);
    return raw;
  }
}

// node_modules/yaml/browser/dist/compose/compose-scalar.js
function composeScalar(ctx, token, tagToken, onError) {
  const { value, type, comment, range } = token.type === "block-scalar" ? resolveBlockScalar(ctx, token, onError) : resolveFlowScalar(token, ctx.options.strict, onError);
  const tagName = tagToken ? ctx.directives.tagName(tagToken.source, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg)) : null;
  let tag;
  if (ctx.options.stringKeys && ctx.atKey) {
    tag = ctx.schema[SCALAR];
  } else if (tagName)
    tag = findScalarTagByName(ctx.schema, value, tagName, tagToken, onError);
  else if (token.type === "scalar")
    tag = findScalarTagByTest(ctx, value, token, onError);
  else
    tag = ctx.schema[SCALAR];
  let scalar;
  try {
    const res = tag.resolve(value, (msg) => onError(tagToken ?? token, "TAG_RESOLVE_FAILED", msg), ctx.options);
    scalar = isScalar(res) ? res : new Scalar(res);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    onError(tagToken ?? token, "TAG_RESOLVE_FAILED", msg);
    scalar = new Scalar(value);
  }
  scalar.range = range;
  scalar.source = value;
  if (type)
    scalar.type = type;
  if (tagName)
    scalar.tag = tagName;
  if (tag.format)
    scalar.format = tag.format;
  if (comment)
    scalar.comment = comment;
  return scalar;
}
function findScalarTagByName(schema4, value, tagName, tagToken, onError) {
  if (tagName === "!")
    return schema4[SCALAR];
  const matchWithTest = [];
  for (const tag of schema4.tags) {
    if (!tag.collection && tag.tag === tagName) {
      if (tag.default && tag.test)
        matchWithTest.push(tag);
      else
        return tag;
    }
  }
  for (const tag of matchWithTest)
    if (tag.test?.test(value))
      return tag;
  const kt = schema4.knownTags[tagName];
  if (kt && !kt.collection) {
    schema4.tags.push(Object.assign({}, kt, { default: false, test: void 0 }));
    return kt;
  }
  onError(tagToken, "TAG_RESOLVE_FAILED", `Unresolved tag: ${tagName}`, tagName !== "tag:yaml.org,2002:str");
  return schema4[SCALAR];
}
function findScalarTagByTest({ atKey, directives, schema: schema4 }, value, token, onError) {
  const tag = schema4.tags.find((tag2) => (tag2.default === true || atKey && tag2.default === "key") && tag2.test?.test(value)) || schema4[SCALAR];
  if (schema4.compat) {
    const compat = schema4.compat.find((tag2) => tag2.default && tag2.test?.test(value)) ?? schema4[SCALAR];
    if (tag.tag !== compat.tag) {
      const ts = directives.tagString(tag.tag);
      const cs = directives.tagString(compat.tag);
      const msg = `Value may be parsed as either ${ts} or ${cs}`;
      onError(token, "TAG_RESOLVE_FAILED", msg, true);
    }
  }
  return tag;
}

// node_modules/yaml/browser/dist/compose/util-empty-scalar-position.js
function emptyScalarPosition(offset, before, pos) {
  if (before) {
    pos ?? (pos = before.length);
    for (let i = pos - 1; i >= 0; --i) {
      let st = before[i];
      switch (st.type) {
        case "space":
        case "comment":
        case "newline":
          offset -= st.source.length;
          continue;
      }
      st = before[++i];
      while (st?.type === "space") {
        offset += st.source.length;
        st = before[++i];
      }
      break;
    }
  }
  return offset;
}

// node_modules/yaml/browser/dist/compose/compose-node.js
var CN = { composeNode, composeEmptyNode };
function composeNode(ctx, token, props, onError) {
  const atKey = ctx.atKey;
  const { spaceBefore, comment, anchor, tag } = props;
  let node;
  let isSrcToken = true;
  switch (token.type) {
    case "alias":
      node = composeAlias(ctx, token, onError);
      if (anchor || tag)
        onError(token, "ALIAS_PROPS", "An alias node must not specify any properties");
      break;
    case "scalar":
    case "single-quoted-scalar":
    case "double-quoted-scalar":
    case "block-scalar":
      node = composeScalar(ctx, token, tag, onError);
      if (anchor)
        node.anchor = anchor.source.substring(1);
      break;
    case "block-map":
    case "block-seq":
    case "flow-collection":
      try {
        node = composeCollection(CN, ctx, token, props, onError);
        if (anchor)
          node.anchor = anchor.source.substring(1);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        onError(token, "RESOURCE_EXHAUSTION", message);
      }
      break;
    default: {
      const message = token.type === "error" ? token.message : `Unsupported token (type: ${token.type})`;
      onError(token, "UNEXPECTED_TOKEN", message);
      isSrcToken = false;
    }
  }
  node ?? (node = composeEmptyNode(ctx, token.offset, void 0, null, props, onError));
  if (anchor && node.anchor === "")
    onError(anchor, "BAD_ALIAS", "Anchor cannot be an empty string");
  if (atKey && ctx.options.stringKeys && (!isScalar(node) || typeof node.value !== "string" || node.tag && node.tag !== "tag:yaml.org,2002:str")) {
    const msg = "With stringKeys, all keys must be strings";
    onError(tag ?? token, "NON_STRING_KEY", msg);
  }
  if (spaceBefore)
    node.spaceBefore = true;
  if (comment) {
    if (token.type === "scalar" && token.source === "")
      node.comment = comment;
    else
      node.commentBefore = comment;
  }
  if (ctx.options.keepSourceTokens && isSrcToken)
    node.srcToken = token;
  return node;
}
function composeEmptyNode(ctx, offset, before, pos, { spaceBefore, comment, anchor, tag, end }, onError) {
  const token = {
    type: "scalar",
    offset: emptyScalarPosition(offset, before, pos),
    indent: -1,
    source: ""
  };
  const node = composeScalar(ctx, token, tag, onError);
  if (anchor) {
    node.anchor = anchor.source.substring(1);
    if (node.anchor === "")
      onError(anchor, "BAD_ALIAS", "Anchor cannot be an empty string");
  }
  if (spaceBefore)
    node.spaceBefore = true;
  if (comment) {
    node.comment = comment;
    node.range[2] = end;
  }
  return node;
}
function composeAlias({ options }, { offset, source, end }, onError) {
  const alias = new Alias(source.substring(1));
  if (alias.source === "")
    onError(offset, "BAD_ALIAS", "Alias cannot be an empty string");
  if (alias.source.endsWith(":"))
    onError(offset + source.length - 1, "BAD_ALIAS", "Alias ending in : is ambiguous", true);
  const valueEnd = offset + source.length;
  const re = resolveEnd(end, valueEnd, options.strict, onError);
  alias.range = [offset, valueEnd, re.offset];
  if (re.comment)
    alias.comment = re.comment;
  return alias;
}

// node_modules/yaml/browser/dist/compose/compose-doc.js
function composeDoc(options, directives, { offset, start, value, end }, onError) {
  const opts = Object.assign({ _directives: directives }, options);
  const doc = new Document(void 0, opts);
  const ctx = {
    atKey: false,
    atRoot: true,
    directives: doc.directives,
    options: doc.options,
    schema: doc.schema
  };
  const props = resolveProps(start, {
    indicator: "doc-start",
    next: value ?? end?.[0],
    offset,
    onError,
    parentIndent: 0,
    startOnNewline: true
  });
  if (props.found) {
    doc.directives.docStart = true;
    if (value && (value.type === "block-map" || value.type === "block-seq") && !props.hasNewline)
      onError(props.end, "MISSING_CHAR", "Block collection cannot start on same line with directives-end marker");
  }
  doc.contents = value ? composeNode(ctx, value, props, onError) : composeEmptyNode(ctx, props.end, start, null, props, onError);
  const contentEnd = doc.contents.range[2];
  const re = resolveEnd(end, contentEnd, false, onError);
  if (re.comment)
    doc.comment = re.comment;
  doc.range = [offset, contentEnd, re.offset];
  return doc;
}

// node_modules/yaml/browser/dist/compose/composer.js
function getErrorPos(src) {
  if (typeof src === "number")
    return [src, src + 1];
  if (Array.isArray(src))
    return src.length === 2 ? src : [src[0], src[1]];
  const { offset, source } = src;
  return [offset, offset + (typeof source === "string" ? source.length : 1)];
}
function parsePrelude(prelude) {
  let comment = "";
  let atComment = false;
  let afterEmptyLine = false;
  for (let i = 0; i < prelude.length; ++i) {
    const source = prelude[i];
    switch (source[0]) {
      case "#":
        comment += (comment === "" ? "" : afterEmptyLine ? "\n\n" : "\n") + (source.substring(1) || " ");
        atComment = true;
        afterEmptyLine = false;
        break;
      case "%":
        if (prelude[i + 1]?.[0] !== "#")
          i += 1;
        atComment = false;
        break;
      default:
        if (!atComment)
          afterEmptyLine = true;
        atComment = false;
    }
  }
  return { comment, afterEmptyLine };
}
var Composer = class {
  constructor(options = {}) {
    this.doc = null;
    this.atDirectives = false;
    this.prelude = [];
    this.errors = [];
    this.warnings = [];
    this.onError = (source, code, message, warning) => {
      const pos = getErrorPos(source);
      if (warning)
        this.warnings.push(new YAMLWarning(pos, code, message));
      else
        this.errors.push(new YAMLParseError(pos, code, message));
    };
    this.directives = new Directives({ version: options.version || "1.2" });
    this.options = options;
  }
  decorate(doc, afterDoc) {
    const { comment, afterEmptyLine } = parsePrelude(this.prelude);
    if (comment) {
      const dc = doc.contents;
      if (afterDoc) {
        doc.comment = doc.comment ? `${doc.comment}
${comment}` : comment;
      } else if (afterEmptyLine || doc.directives.docStart || !dc) {
        doc.commentBefore = comment;
      } else if (isCollection(dc) && !dc.flow && dc.items.length > 0) {
        let it = dc.items[0];
        if (isPair(it))
          it = it.key;
        const cb = it.commentBefore;
        it.commentBefore = cb ? `${comment}
${cb}` : comment;
      } else {
        const cb = dc.commentBefore;
        dc.commentBefore = cb ? `${comment}
${cb}` : comment;
      }
    }
    if (afterDoc) {
      for (let i = 0; i < this.errors.length; ++i)
        doc.errors.push(this.errors[i]);
      for (let i = 0; i < this.warnings.length; ++i)
        doc.warnings.push(this.warnings[i]);
    } else {
      doc.errors = this.errors;
      doc.warnings = this.warnings;
    }
    this.prelude = [];
    this.errors = [];
    this.warnings = [];
  }
  /**
   * Current stream status information.
   *
   * Mostly useful at the end of input for an empty stream.
   */
  streamInfo() {
    return {
      comment: parsePrelude(this.prelude).comment,
      directives: this.directives,
      errors: this.errors,
      warnings: this.warnings
    };
  }
  /**
   * Compose tokens into documents.
   *
   * @param forceDoc - If the stream contains no document, still emit a final document including any comments and directives that would be applied to a subsequent document.
   * @param endOffset - Should be set if `forceDoc` is also set, to set the document range end and to indicate errors correctly.
   */
  *compose(tokens, forceDoc = false, endOffset = -1) {
    for (const token of tokens)
      yield* this.next(token);
    yield* this.end(forceDoc, endOffset);
  }
  /** Advance the composer by one CST token. */
  *next(token) {
    switch (token.type) {
      case "directive":
        this.directives.add(token.source, (offset, message, warning) => {
          const pos = getErrorPos(token);
          pos[0] += offset;
          this.onError(pos, "BAD_DIRECTIVE", message, warning);
        });
        this.prelude.push(token.source);
        this.atDirectives = true;
        break;
      case "document": {
        const doc = composeDoc(this.options, this.directives, token, this.onError);
        if (this.atDirectives && !doc.directives.docStart)
          this.onError(token, "MISSING_CHAR", "Missing directives-end/doc-start indicator line");
        this.decorate(doc, false);
        if (this.doc)
          yield this.doc;
        this.doc = doc;
        this.atDirectives = false;
        break;
      }
      case "byte-order-mark":
      case "space":
        break;
      case "comment":
      case "newline":
        this.prelude.push(token.source);
        break;
      case "error": {
        const msg = token.source ? `${token.message}: ${JSON.stringify(token.source)}` : token.message;
        const error = new YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", msg);
        if (this.atDirectives || !this.doc)
          this.errors.push(error);
        else
          this.doc.errors.push(error);
        break;
      }
      case "doc-end": {
        if (!this.doc) {
          const msg = "Unexpected doc-end without preceding document";
          this.errors.push(new YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", msg));
          break;
        }
        this.doc.directives.docEnd = true;
        const end = resolveEnd(token.end, token.offset + token.source.length, this.doc.options.strict, this.onError);
        this.decorate(this.doc, true);
        if (end.comment) {
          const dc = this.doc.comment;
          this.doc.comment = dc ? `${dc}
${end.comment}` : end.comment;
        }
        this.doc.range[2] = end.offset;
        break;
      }
      default:
        this.errors.push(new YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", `Unsupported token ${token.type}`));
    }
  }
  /**
   * Call at end of input to yield any remaining document.
   *
   * @param forceDoc - If the stream contains no document, still emit a final document including any comments and directives that would be applied to a subsequent document.
   * @param endOffset - Should be set if `forceDoc` is also set, to set the document range end and to indicate errors correctly.
   */
  *end(forceDoc = false, endOffset = -1) {
    if (this.doc) {
      this.decorate(this.doc, true);
      yield this.doc;
      this.doc = null;
    } else if (forceDoc) {
      const opts = Object.assign({ _directives: this.directives }, this.options);
      const doc = new Document(void 0, opts);
      if (this.atDirectives)
        this.onError(endOffset, "MISSING_CHAR", "Missing directives-end indicator line");
      doc.range = [0, endOffset, endOffset];
      this.decorate(doc, false);
      yield doc;
    }
  }
};

// node_modules/yaml/browser/dist/parse/cst-visit.js
var BREAK2 = /* @__PURE__ */ Symbol("break visit");
var SKIP2 = /* @__PURE__ */ Symbol("skip children");
var REMOVE2 = /* @__PURE__ */ Symbol("remove item");
function visit2(cst, visitor) {
  if ("type" in cst && cst.type === "document")
    cst = { start: cst.start, value: cst.value };
  _visit(Object.freeze([]), cst, visitor);
}
visit2.BREAK = BREAK2;
visit2.SKIP = SKIP2;
visit2.REMOVE = REMOVE2;
visit2.itemAtPath = (cst, path) => {
  let item = cst;
  for (const [field, index] of path) {
    const tok = item?.[field];
    if (tok && "items" in tok) {
      item = tok.items[index];
    } else
      return void 0;
  }
  return item;
};
visit2.parentCollection = (cst, path) => {
  const parent = visit2.itemAtPath(cst, path.slice(0, -1));
  const field = path[path.length - 1][0];
  const coll = parent?.[field];
  if (coll && "items" in coll)
    return coll;
  throw new Error("Parent collection not found");
};
function _visit(path, item, visitor) {
  let ctrl = visitor(item, path);
  if (typeof ctrl === "symbol")
    return ctrl;
  for (const field of ["key", "value"]) {
    const token = item[field];
    if (token && "items" in token) {
      for (let i = 0; i < token.items.length; ++i) {
        const ci = _visit(Object.freeze(path.concat([[field, i]])), token.items[i], visitor);
        if (typeof ci === "number")
          i = ci - 1;
        else if (ci === BREAK2)
          return BREAK2;
        else if (ci === REMOVE2) {
          token.items.splice(i, 1);
          i -= 1;
        }
      }
      if (typeof ctrl === "function" && field === "key")
        ctrl = ctrl(item, path);
    }
  }
  return typeof ctrl === "function" ? ctrl(item, path) : ctrl;
}

// node_modules/yaml/browser/dist/parse/cst.js
var BOM = "\uFEFF";
var DOCUMENT = "";
var FLOW_END = "";
var SCALAR2 = "";
function tokenType(source) {
  switch (source) {
    case BOM:
      return "byte-order-mark";
    case DOCUMENT:
      return "doc-mode";
    case FLOW_END:
      return "flow-error-end";
    case SCALAR2:
      return "scalar";
    case "---":
      return "doc-start";
    case "...":
      return "doc-end";
    case "":
    case "\n":
    case "\r\n":
      return "newline";
    case "-":
      return "seq-item-ind";
    case "?":
      return "explicit-key-ind";
    case ":":
      return "map-value-ind";
    case "{":
      return "flow-map-start";
    case "}":
      return "flow-map-end";
    case "[":
      return "flow-seq-start";
    case "]":
      return "flow-seq-end";
    case ",":
      return "comma";
  }
  switch (source[0]) {
    case " ":
    case "	":
      return "space";
    case "#":
      return "comment";
    case "%":
      return "directive-line";
    case "*":
      return "alias";
    case "&":
      return "anchor";
    case "!":
      return "tag";
    case "'":
      return "single-quoted-scalar";
    case '"':
      return "double-quoted-scalar";
    case "|":
    case ">":
      return "block-scalar-header";
  }
  return null;
}

// node_modules/yaml/browser/dist/parse/lexer.js
function isEmpty(ch) {
  switch (ch) {
    case void 0:
    case " ":
    case "\n":
    case "\r":
    case "	":
      return true;
    default:
      return false;
  }
}
var hexDigits = new Set("0123456789ABCDEFabcdef");
var tagChars = new Set("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-#;/?:@&=+$_.!~*'()");
var flowIndicatorChars = new Set(",[]{}");
var invalidAnchorChars = new Set(" ,[]{}\n\r	");
var isNotAnchorChar = (ch) => !ch || invalidAnchorChars.has(ch);
var Lexer = class {
  constructor() {
    this.atEnd = false;
    this.blockScalarIndent = -1;
    this.blockScalarKeep = false;
    this.buffer = "";
    this.flowKey = false;
    this.flowLevel = 0;
    this.indentNext = 0;
    this.indentValue = 0;
    this.lineEndPos = null;
    this.next = null;
    this.pos = 0;
  }
  /**
   * Generate YAML tokens from the `source` string. If `incomplete`,
   * a part of the last line may be left as a buffer for the next call.
   *
   * @returns A generator of lexical tokens
   */
  *lex(source, incomplete = false) {
    if (source) {
      if (typeof source !== "string")
        throw TypeError("source is not a string");
      this.buffer = this.buffer ? this.buffer + source : source;
      this.lineEndPos = null;
    }
    this.atEnd = !incomplete;
    let next = this.next ?? "stream";
    while (next && (incomplete || this.hasChars(1)))
      next = yield* this.parseNext(next);
  }
  atLineEnd() {
    let i = this.pos;
    let ch = this.buffer[i];
    while (ch === " " || ch === "	")
      ch = this.buffer[++i];
    if (!ch || ch === "#" || ch === "\n")
      return true;
    if (ch === "\r")
      return this.buffer[i + 1] === "\n";
    return false;
  }
  charAt(n) {
    return this.buffer[this.pos + n];
  }
  continueScalar(offset) {
    let ch = this.buffer[offset];
    if (this.indentNext > 0) {
      let indent = 0;
      while (ch === " ")
        ch = this.buffer[++indent + offset];
      if (ch === "\r") {
        const next = this.buffer[indent + offset + 1];
        if (next === "\n" || !next && !this.atEnd)
          return offset + indent + 1;
      }
      return ch === "\n" || indent >= this.indentNext || !ch && !this.atEnd ? offset + indent : -1;
    }
    if (ch === "-" || ch === ".") {
      const dt = this.buffer.substr(offset, 3);
      if ((dt === "---" || dt === "...") && isEmpty(this.buffer[offset + 3]))
        return -1;
    }
    return offset;
  }
  getLine() {
    let end = this.lineEndPos;
    if (typeof end !== "number" || end !== -1 && end < this.pos) {
      end = this.buffer.indexOf("\n", this.pos);
      this.lineEndPos = end;
    }
    if (end === -1)
      return this.atEnd ? this.buffer.substring(this.pos) : null;
    if (this.buffer[end - 1] === "\r")
      end -= 1;
    return this.buffer.substring(this.pos, end);
  }
  hasChars(n) {
    return this.pos + n <= this.buffer.length;
  }
  setNext(state) {
    this.buffer = this.buffer.substring(this.pos);
    this.pos = 0;
    this.lineEndPos = null;
    this.next = state;
    return null;
  }
  peek(n) {
    return this.buffer.substr(this.pos, n);
  }
  *parseNext(next) {
    switch (next) {
      case "stream":
        return yield* this.parseStream();
      case "line-start":
        return yield* this.parseLineStart();
      case "block-start":
        return yield* this.parseBlockStart();
      case "doc":
        return yield* this.parseDocument();
      case "flow":
        return yield* this.parseFlowCollection();
      case "quoted-scalar":
        return yield* this.parseQuotedScalar();
      case "block-scalar":
        return yield* this.parseBlockScalar();
      case "plain-scalar":
        return yield* this.parsePlainScalar();
    }
  }
  *parseStream() {
    let line = this.getLine();
    if (line === null)
      return this.setNext("stream");
    if (line[0] === BOM) {
      yield* this.pushCount(1);
      line = line.substring(1);
    }
    if (line[0] === "%") {
      let dirEnd = line.length;
      let cs = line.indexOf("#");
      while (cs !== -1) {
        const ch = line[cs - 1];
        if (ch === " " || ch === "	") {
          dirEnd = cs - 1;
          break;
        } else {
          cs = line.indexOf("#", cs + 1);
        }
      }
      while (true) {
        const ch = line[dirEnd - 1];
        if (ch === " " || ch === "	")
          dirEnd -= 1;
        else
          break;
      }
      const n = (yield* this.pushCount(dirEnd)) + (yield* this.pushSpaces(true));
      yield* this.pushCount(line.length - n);
      this.pushNewline();
      return "stream";
    }
    if (this.atLineEnd()) {
      const sp = yield* this.pushSpaces(true);
      yield* this.pushCount(line.length - sp);
      yield* this.pushNewline();
      return "stream";
    }
    yield DOCUMENT;
    return yield* this.parseLineStart();
  }
  *parseLineStart() {
    const ch = this.charAt(0);
    if (!ch && !this.atEnd)
      return this.setNext("line-start");
    if (ch === "-" || ch === ".") {
      if (!this.atEnd && !this.hasChars(4))
        return this.setNext("line-start");
      const s2 = this.peek(3);
      if ((s2 === "---" || s2 === "...") && isEmpty(this.charAt(3))) {
        yield* this.pushCount(3);
        this.indentValue = 0;
        this.indentNext = 0;
        return s2 === "---" ? "doc" : "stream";
      }
    }
    this.indentValue = yield* this.pushSpaces(false);
    if (this.indentNext > this.indentValue && !isEmpty(this.charAt(1)))
      this.indentNext = this.indentValue;
    return yield* this.parseBlockStart();
  }
  *parseBlockStart() {
    const [ch0, ch1] = this.peek(2);
    if (!ch1 && !this.atEnd)
      return this.setNext("block-start");
    if ((ch0 === "-" || ch0 === "?" || ch0 === ":") && isEmpty(ch1)) {
      const n = (yield* this.pushCount(1)) + (yield* this.pushSpaces(true));
      this.indentNext = this.indentValue + 1;
      this.indentValue += n;
      return "block-start";
    }
    return "doc";
  }
  *parseDocument() {
    yield* this.pushSpaces(true);
    const line = this.getLine();
    if (line === null)
      return this.setNext("doc");
    let n = yield* this.pushIndicators();
    switch (line[n]) {
      case "#":
        yield* this.pushCount(line.length - n);
      // fallthrough
      case void 0:
        yield* this.pushNewline();
        return yield* this.parseLineStart();
      case "{":
      case "[":
        yield* this.pushCount(1);
        this.flowKey = false;
        this.flowLevel = 1;
        return "flow";
      case "}":
      case "]":
        yield* this.pushCount(1);
        return "doc";
      case "*":
        yield* this.pushUntil(isNotAnchorChar);
        return "doc";
      case '"':
      case "'":
        return yield* this.parseQuotedScalar();
      case "|":
      case ">":
        n += yield* this.parseBlockScalarHeader();
        n += yield* this.pushSpaces(true);
        yield* this.pushCount(line.length - n);
        yield* this.pushNewline();
        return yield* this.parseBlockScalar();
      default:
        return yield* this.parsePlainScalar();
    }
  }
  *parseFlowCollection() {
    let nl, sp;
    let indent = -1;
    do {
      nl = yield* this.pushNewline();
      if (nl > 0) {
        sp = yield* this.pushSpaces(false);
        this.indentValue = indent = sp;
      } else {
        sp = 0;
      }
      sp += yield* this.pushSpaces(true);
    } while (nl + sp > 0);
    const line = this.getLine();
    if (line === null)
      return this.setNext("flow");
    if (indent !== -1 && indent < this.indentNext && line[0] !== "#" || indent === 0 && (line.startsWith("---") || line.startsWith("...")) && isEmpty(line[3])) {
      const atFlowEndMarker = indent === this.indentNext - 1 && this.flowLevel === 1 && (line[0] === "]" || line[0] === "}");
      if (!atFlowEndMarker) {
        this.flowLevel = 0;
        yield FLOW_END;
        return yield* this.parseLineStart();
      }
    }
    let n = 0;
    while (line[n] === ",") {
      n += yield* this.pushCount(1);
      n += yield* this.pushSpaces(true);
      this.flowKey = false;
    }
    n += yield* this.pushIndicators();
    switch (line[n]) {
      case void 0:
        return "flow";
      case "#":
        yield* this.pushCount(line.length - n);
        return "flow";
      case "{":
      case "[":
        yield* this.pushCount(1);
        this.flowKey = false;
        this.flowLevel += 1;
        return "flow";
      case "}":
      case "]":
        yield* this.pushCount(1);
        this.flowKey = true;
        this.flowLevel -= 1;
        return this.flowLevel ? "flow" : "doc";
      case "*":
        yield* this.pushUntil(isNotAnchorChar);
        return "flow";
      case '"':
      case "'":
        this.flowKey = true;
        return yield* this.parseQuotedScalar();
      case ":": {
        const next = this.charAt(1);
        if (this.flowKey || isEmpty(next) || next === ",") {
          this.flowKey = false;
          yield* this.pushCount(1);
          yield* this.pushSpaces(true);
          return "flow";
        }
      }
      // fallthrough
      default:
        this.flowKey = false;
        return yield* this.parsePlainScalar();
    }
  }
  *parseQuotedScalar() {
    const quote2 = this.charAt(0);
    let end = this.buffer.indexOf(quote2, this.pos + 1);
    if (quote2 === "'") {
      while (end !== -1 && this.buffer[end + 1] === "'")
        end = this.buffer.indexOf("'", end + 2);
    } else {
      while (end !== -1) {
        let n = 0;
        while (this.buffer[end - 1 - n] === "\\")
          n += 1;
        if (n % 2 === 0)
          break;
        end = this.buffer.indexOf('"', end + 1);
      }
    }
    const qb = this.buffer.substring(0, end);
    let nl = qb.indexOf("\n", this.pos);
    if (nl !== -1) {
      while (nl !== -1) {
        const cs = this.continueScalar(nl + 1);
        if (cs === -1)
          break;
        nl = qb.indexOf("\n", cs);
      }
      if (nl !== -1) {
        end = nl - (qb[nl - 1] === "\r" ? 2 : 1);
      }
    }
    if (end === -1) {
      if (!this.atEnd)
        return this.setNext("quoted-scalar");
      end = this.buffer.length;
    }
    yield* this.pushToIndex(end + 1, false);
    return this.flowLevel ? "flow" : "doc";
  }
  *parseBlockScalarHeader() {
    this.blockScalarIndent = -1;
    this.blockScalarKeep = false;
    let i = this.pos;
    while (true) {
      const ch = this.buffer[++i];
      if (ch === "+")
        this.blockScalarKeep = true;
      else if (ch > "0" && ch <= "9")
        this.blockScalarIndent = Number(ch) - 1;
      else if (ch !== "-")
        break;
    }
    return yield* this.pushUntil((ch) => isEmpty(ch) || ch === "#");
  }
  *parseBlockScalar() {
    let nl = this.pos - 1;
    let indent = 0;
    let ch;
    loop: for (let i2 = this.pos; ch = this.buffer[i2]; ++i2) {
      switch (ch) {
        case " ":
          indent += 1;
          break;
        case "\n":
          nl = i2;
          indent = 0;
          break;
        case "\r": {
          const next = this.buffer[i2 + 1];
          if (!next && !this.atEnd)
            return this.setNext("block-scalar");
          if (next === "\n")
            break;
        }
        // fallthrough
        default:
          break loop;
      }
    }
    if (!ch && !this.atEnd)
      return this.setNext("block-scalar");
    if (indent >= this.indentNext) {
      if (this.blockScalarIndent === -1)
        this.indentNext = indent;
      else {
        this.indentNext = this.blockScalarIndent + (this.indentNext === 0 ? 1 : this.indentNext);
      }
      do {
        const cs = this.continueScalar(nl + 1);
        if (cs === -1)
          break;
        nl = this.buffer.indexOf("\n", cs);
      } while (nl !== -1);
      if (nl === -1) {
        if (!this.atEnd)
          return this.setNext("block-scalar");
        nl = this.buffer.length;
      }
    }
    let i = nl + 1;
    ch = this.buffer[i];
    while (ch === " ")
      ch = this.buffer[++i];
    if (ch === "	") {
      while (ch === "	" || ch === " " || ch === "\r" || ch === "\n")
        ch = this.buffer[++i];
      nl = i - 1;
    } else if (!this.blockScalarKeep) {
      do {
        let i2 = nl - 1;
        let ch2 = this.buffer[i2];
        if (ch2 === "\r")
          ch2 = this.buffer[--i2];
        const lastChar = i2;
        while (ch2 === " ")
          ch2 = this.buffer[--i2];
        if (ch2 === "\n" && i2 >= this.pos && i2 + 1 + indent > lastChar)
          nl = i2;
        else
          break;
      } while (true);
    }
    yield SCALAR2;
    yield* this.pushToIndex(nl + 1, true);
    return yield* this.parseLineStart();
  }
  *parsePlainScalar() {
    const inFlow = this.flowLevel > 0;
    let end = this.pos - 1;
    let i = this.pos - 1;
    let ch;
    while (ch = this.buffer[++i]) {
      if (ch === ":") {
        const next = this.buffer[i + 1];
        if (isEmpty(next) || inFlow && flowIndicatorChars.has(next))
          break;
        end = i;
      } else if (isEmpty(ch)) {
        let next = this.buffer[i + 1];
        if (ch === "\r") {
          if (next === "\n") {
            i += 1;
            ch = "\n";
            next = this.buffer[i + 1];
          } else
            end = i;
        }
        if (next === "#" || inFlow && flowIndicatorChars.has(next))
          break;
        if (ch === "\n") {
          const cs = this.continueScalar(i + 1);
          if (cs === -1)
            break;
          i = Math.max(i, cs - 2);
        }
      } else {
        if (inFlow && flowIndicatorChars.has(ch))
          break;
        end = i;
      }
    }
    if (!ch && !this.atEnd)
      return this.setNext("plain-scalar");
    yield SCALAR2;
    yield* this.pushToIndex(end + 1, true);
    return inFlow ? "flow" : "doc";
  }
  *pushCount(n) {
    if (n > 0) {
      yield this.buffer.substr(this.pos, n);
      this.pos += n;
      return n;
    }
    return 0;
  }
  *pushToIndex(i, allowEmpty) {
    const s2 = this.buffer.slice(this.pos, i);
    if (s2) {
      yield s2;
      this.pos += s2.length;
      return s2.length;
    } else if (allowEmpty)
      yield "";
    return 0;
  }
  *pushIndicators() {
    let n = 0;
    loop: while (true) {
      switch (this.charAt(0)) {
        case "!":
          n += yield* this.pushTag();
          n += yield* this.pushSpaces(true);
          continue loop;
        case "&":
          n += yield* this.pushUntil(isNotAnchorChar);
          n += yield* this.pushSpaces(true);
          continue loop;
        case "-":
        // this is an error
        case "?":
        // this is an error outside flow collections
        case ":": {
          const inFlow = this.flowLevel > 0;
          const ch1 = this.charAt(1);
          if (isEmpty(ch1) || inFlow && flowIndicatorChars.has(ch1)) {
            if (!inFlow)
              this.indentNext = this.indentValue + 1;
            else if (this.flowKey)
              this.flowKey = false;
            n += yield* this.pushCount(1);
            n += yield* this.pushSpaces(true);
            continue loop;
          }
        }
      }
      break loop;
    }
    return n;
  }
  *pushTag() {
    if (this.charAt(1) === "<") {
      let i = this.pos + 2;
      let ch = this.buffer[i];
      while (!isEmpty(ch) && ch !== ">")
        ch = this.buffer[++i];
      return yield* this.pushToIndex(ch === ">" ? i + 1 : i, false);
    } else {
      let i = this.pos + 1;
      let ch = this.buffer[i];
      while (ch) {
        if (tagChars.has(ch))
          ch = this.buffer[++i];
        else if (ch === "%" && hexDigits.has(this.buffer[i + 1]) && hexDigits.has(this.buffer[i + 2])) {
          ch = this.buffer[i += 3];
        } else
          break;
      }
      return yield* this.pushToIndex(i, false);
    }
  }
  *pushNewline() {
    const ch = this.buffer[this.pos];
    if (ch === "\n")
      return yield* this.pushCount(1);
    else if (ch === "\r" && this.charAt(1) === "\n")
      return yield* this.pushCount(2);
    else
      return 0;
  }
  *pushSpaces(allowTabs) {
    let i = this.pos - 1;
    let ch;
    do {
      ch = this.buffer[++i];
    } while (ch === " " || allowTabs && ch === "	");
    const n = i - this.pos;
    if (n > 0) {
      yield this.buffer.substr(this.pos, n);
      this.pos = i;
    }
    return n;
  }
  *pushUntil(test) {
    let i = this.pos;
    let ch = this.buffer[i];
    while (!test(ch))
      ch = this.buffer[++i];
    return yield* this.pushToIndex(i, false);
  }
};

// node_modules/yaml/browser/dist/parse/line-counter.js
var LineCounter = class {
  constructor() {
    this.lineStarts = [];
    this.addNewLine = (offset) => this.lineStarts.push(offset);
    this.linePos = (offset) => {
      let low = 0;
      let high = this.lineStarts.length;
      while (low < high) {
        const mid = low + high >> 1;
        if (this.lineStarts[mid] < offset)
          low = mid + 1;
        else
          high = mid;
      }
      if (this.lineStarts[low] === offset)
        return { line: low + 1, col: 1 };
      if (low === 0)
        return { line: 0, col: offset };
      const start = this.lineStarts[low - 1];
      return { line: low, col: offset - start + 1 };
    };
  }
};

// node_modules/yaml/browser/dist/parse/parser.js
function includesToken(list, type) {
  for (let i = 0; i < list.length; ++i)
    if (list[i].type === type)
      return true;
  return false;
}
function findNonEmptyIndex(list) {
  for (let i = 0; i < list.length; ++i) {
    switch (list[i].type) {
      case "space":
      case "comment":
      case "newline":
        break;
      default:
        return i;
    }
  }
  return -1;
}
function isFlowToken(token) {
  switch (token?.type) {
    case "alias":
    case "scalar":
    case "single-quoted-scalar":
    case "double-quoted-scalar":
    case "flow-collection":
      return true;
    default:
      return false;
  }
}
function getPrevProps(parent) {
  switch (parent.type) {
    case "document":
      return parent.start;
    case "block-map": {
      const it = parent.items[parent.items.length - 1];
      return it.sep ?? it.start;
    }
    case "block-seq":
      return parent.items[parent.items.length - 1].start;
    /* istanbul ignore next should not happen */
    default:
      return [];
  }
}
function getFirstKeyStartProps(prev) {
  if (prev.length === 0)
    return [];
  let i = prev.length;
  loop: while (--i >= 0) {
    switch (prev[i].type) {
      case "doc-start":
      case "explicit-key-ind":
      case "map-value-ind":
      case "seq-item-ind":
      case "newline":
        break loop;
    }
  }
  while (prev[++i]?.type === "space") {
  }
  return prev.splice(i, prev.length);
}
function arrayPushArray(target, source) {
  if (source.length < 1e5)
    Array.prototype.push.apply(target, source);
  else
    for (let i = 0; i < source.length; ++i)
      target.push(source[i]);
}
function fixFlowSeqItems(fc) {
  if (fc.start.type === "flow-seq-start") {
    for (const it of fc.items) {
      if (it.sep && !it.value && !includesToken(it.start, "explicit-key-ind") && !includesToken(it.sep, "map-value-ind")) {
        if (it.key)
          it.value = it.key;
        delete it.key;
        if (isFlowToken(it.value)) {
          if (it.value.end)
            arrayPushArray(it.value.end, it.sep);
          else
            it.value.end = it.sep;
        } else
          arrayPushArray(it.start, it.sep);
        delete it.sep;
      }
    }
  }
}
var Parser = class {
  /**
   * @param onNewLine - If defined, called separately with the start position of
   *   each new line (in `parse()`, including the start of input).
   */
  constructor(onNewLine) {
    this.atNewLine = true;
    this.atScalar = false;
    this.indent = 0;
    this.offset = 0;
    this.onKeyLine = false;
    this.stack = [];
    this.source = "";
    this.type = "";
    this.lexer = new Lexer();
    this.onNewLine = onNewLine;
  }
  /**
   * Parse `source` as a YAML stream.
   * If `incomplete`, a part of the last line may be left as a buffer for the next call.
   *
   * Errors are not thrown, but yielded as `{ type: 'error', message }` tokens.
   *
   * @returns A generator of tokens representing each directive, document, and other structure.
   */
  *parse(source, incomplete = false) {
    if (this.onNewLine && this.offset === 0)
      this.onNewLine(0);
    for (const lexeme of this.lexer.lex(source, incomplete))
      yield* this.next(lexeme);
    if (!incomplete)
      yield* this.end();
  }
  /**
   * Advance the parser by the `source` of one lexical token.
   */
  *next(source) {
    this.source = source;
    if (this.atScalar) {
      this.atScalar = false;
      yield* this.step();
      this.offset += source.length;
      return;
    }
    const type = tokenType(source);
    if (!type) {
      const message = `Not a YAML token: ${source}`;
      yield* this.pop({ type: "error", offset: this.offset, message, source });
      this.offset += source.length;
    } else if (type === "scalar") {
      this.atNewLine = false;
      this.atScalar = true;
      this.type = "scalar";
    } else {
      this.type = type;
      yield* this.step();
      switch (type) {
        case "newline":
          this.atNewLine = true;
          this.indent = 0;
          if (this.onNewLine)
            this.onNewLine(this.offset + source.length);
          break;
        case "space":
          if (this.atNewLine && source[0] === " ")
            this.indent += source.length;
          break;
        case "explicit-key-ind":
        case "map-value-ind":
        case "seq-item-ind":
          if (this.atNewLine)
            this.indent += source.length;
          break;
        case "doc-mode":
        case "flow-error-end":
          return;
        default:
          this.atNewLine = false;
      }
      this.offset += source.length;
    }
  }
  /** Call at end of input to push out any remaining constructions */
  *end() {
    while (this.stack.length > 0)
      yield* this.pop();
  }
  get sourceToken() {
    const st = {
      type: this.type,
      offset: this.offset,
      indent: this.indent,
      source: this.source
    };
    return st;
  }
  *step() {
    const top2 = this.peek(1);
    if (this.type === "doc-end" && top2?.type !== "doc-end") {
      while (this.stack.length > 0)
        yield* this.pop();
      this.stack.push({
        type: "doc-end",
        offset: this.offset,
        source: this.source
      });
      return;
    }
    if (!top2)
      return yield* this.stream();
    switch (top2.type) {
      case "document":
        return yield* this.document(top2);
      case "alias":
      case "scalar":
      case "single-quoted-scalar":
      case "double-quoted-scalar":
        return yield* this.scalar(top2);
      case "block-scalar":
        return yield* this.blockScalar(top2);
      case "block-map":
        return yield* this.blockMap(top2);
      case "block-seq":
        return yield* this.blockSequence(top2);
      case "flow-collection":
        return yield* this.flowCollection(top2);
      case "doc-end":
        return yield* this.documentEnd(top2);
    }
    yield* this.pop();
  }
  peek(n) {
    return this.stack[this.stack.length - n];
  }
  *pop(error) {
    const token = error ?? this.stack.pop();
    if (!token) {
      const message = "Tried to pop an empty stack";
      yield { type: "error", offset: this.offset, source: "", message };
    } else if (this.stack.length === 0) {
      yield token;
    } else {
      const top2 = this.peek(1);
      if (token.type === "block-scalar") {
        token.indent = "indent" in top2 ? top2.indent : 0;
      } else if (token.type === "flow-collection" && top2.type === "document") {
        token.indent = 0;
      }
      if (token.type === "flow-collection")
        fixFlowSeqItems(token);
      switch (top2.type) {
        case "document":
          top2.value = token;
          break;
        case "block-scalar":
          top2.props.push(token);
          break;
        case "block-map": {
          const it = top2.items[top2.items.length - 1];
          if (it.value) {
            top2.items.push({ start: [], key: token, sep: [] });
            this.onKeyLine = true;
            return;
          } else if (it.sep) {
            it.value = token;
          } else {
            Object.assign(it, { key: token, sep: [] });
            this.onKeyLine = !it.explicitKey;
            return;
          }
          break;
        }
        case "block-seq": {
          const it = top2.items[top2.items.length - 1];
          if (it.value)
            top2.items.push({ start: [], value: token });
          else
            it.value = token;
          break;
        }
        case "flow-collection": {
          const it = top2.items[top2.items.length - 1];
          if (!it || it.value)
            top2.items.push({ start: [], key: token, sep: [] });
          else if (it.sep)
            it.value = token;
          else
            Object.assign(it, { key: token, sep: [] });
          return;
        }
        /* istanbul ignore next should not happen */
        default:
          yield* this.pop();
          yield* this.pop(token);
      }
      if ((top2.type === "document" || top2.type === "block-map" || top2.type === "block-seq") && (token.type === "block-map" || token.type === "block-seq")) {
        const last = token.items[token.items.length - 1];
        if (last && !last.sep && !last.value && last.start.length > 0 && findNonEmptyIndex(last.start) === -1 && (token.indent === 0 || last.start.every((st) => st.type !== "comment" || st.indent < token.indent))) {
          if (top2.type === "document")
            top2.end = last.start;
          else
            top2.items.push({ start: last.start });
          token.items.splice(-1, 1);
        }
      }
    }
  }
  *stream() {
    switch (this.type) {
      case "directive-line":
        yield { type: "directive", offset: this.offset, source: this.source };
        return;
      case "byte-order-mark":
      case "space":
      case "comment":
      case "newline":
        yield this.sourceToken;
        return;
      case "doc-mode":
      case "doc-start": {
        const doc = {
          type: "document",
          offset: this.offset,
          start: []
        };
        if (this.type === "doc-start")
          doc.start.push(this.sourceToken);
        this.stack.push(doc);
        return;
      }
    }
    yield {
      type: "error",
      offset: this.offset,
      message: `Unexpected ${this.type} token in YAML stream`,
      source: this.source
    };
  }
  *document(doc) {
    if (doc.value)
      return yield* this.lineEnd(doc);
    switch (this.type) {
      case "doc-start": {
        if (findNonEmptyIndex(doc.start) !== -1) {
          yield* this.pop();
          yield* this.step();
        } else
          doc.start.push(this.sourceToken);
        return;
      }
      case "anchor":
      case "tag":
      case "space":
      case "comment":
      case "newline":
        doc.start.push(this.sourceToken);
        return;
    }
    const bv = this.startBlockValue(doc);
    if (bv)
      this.stack.push(bv);
    else {
      yield {
        type: "error",
        offset: this.offset,
        message: `Unexpected ${this.type} token in YAML document`,
        source: this.source
      };
    }
  }
  *scalar(scalar) {
    if (this.type === "map-value-ind") {
      const prev = getPrevProps(this.peek(2));
      const start = getFirstKeyStartProps(prev);
      let sep;
      if (scalar.end) {
        sep = scalar.end;
        sep.push(this.sourceToken);
        delete scalar.end;
      } else
        sep = [this.sourceToken];
      const map2 = {
        type: "block-map",
        offset: scalar.offset,
        indent: scalar.indent,
        items: [{ start, key: scalar, sep }]
      };
      this.onKeyLine = true;
      this.stack[this.stack.length - 1] = map2;
    } else
      yield* this.lineEnd(scalar);
  }
  *blockScalar(scalar) {
    switch (this.type) {
      case "space":
      case "comment":
      case "newline":
        scalar.props.push(this.sourceToken);
        return;
      case "scalar":
        scalar.source = this.source;
        this.atNewLine = true;
        this.indent = 0;
        if (this.onNewLine) {
          let nl = this.source.indexOf("\n") + 1;
          while (nl !== 0) {
            this.onNewLine(this.offset + nl);
            nl = this.source.indexOf("\n", nl) + 1;
          }
        }
        yield* this.pop();
        break;
      /* istanbul ignore next should not happen */
      default:
        yield* this.pop();
        yield* this.step();
    }
  }
  *blockMap(map2) {
    const it = map2.items[map2.items.length - 1];
    switch (this.type) {
      case "newline":
        this.onKeyLine = false;
        if (it.value) {
          const end = "end" in it.value ? it.value.end : void 0;
          const last = Array.isArray(end) ? end[end.length - 1] : void 0;
          if (last?.type === "comment")
            end?.push(this.sourceToken);
          else
            map2.items.push({ start: [this.sourceToken] });
        } else if (it.sep) {
          it.sep.push(this.sourceToken);
        } else {
          it.start.push(this.sourceToken);
        }
        return;
      case "space":
      case "comment":
        if (it.value) {
          map2.items.push({ start: [this.sourceToken] });
        } else if (it.sep) {
          it.sep.push(this.sourceToken);
        } else {
          if (this.atIndentedComment(it.start, map2.indent)) {
            const prev = map2.items[map2.items.length - 2];
            const end = prev?.value?.end;
            if (Array.isArray(end)) {
              arrayPushArray(end, it.start);
              end.push(this.sourceToken);
              map2.items.pop();
              return;
            }
          }
          it.start.push(this.sourceToken);
        }
        return;
    }
    if (this.indent >= map2.indent) {
      const atMapIndent = !this.onKeyLine && this.indent === map2.indent;
      const atNextItem = atMapIndent && (it.sep || it.explicitKey) && this.type !== "seq-item-ind";
      let start = [];
      if (atNextItem && it.sep && !it.value) {
        const nl = [];
        for (let i = 0; i < it.sep.length; ++i) {
          const st = it.sep[i];
          switch (st.type) {
            case "newline":
              nl.push(i);
              break;
            case "space":
              break;
            case "comment":
              if (st.indent > map2.indent)
                nl.length = 0;
              break;
            default:
              nl.length = 0;
          }
        }
        if (nl.length >= 2)
          start = it.sep.splice(nl[1]);
      }
      switch (this.type) {
        case "anchor":
        case "tag":
          if (atNextItem || it.value) {
            start.push(this.sourceToken);
            map2.items.push({ start });
            this.onKeyLine = true;
          } else if (it.sep) {
            it.sep.push(this.sourceToken);
          } else {
            it.start.push(this.sourceToken);
          }
          return;
        case "explicit-key-ind":
          if (!it.sep && !it.explicitKey) {
            it.start.push(this.sourceToken);
            it.explicitKey = true;
          } else if (atNextItem || it.value) {
            start.push(this.sourceToken);
            map2.items.push({ start, explicitKey: true });
          } else {
            this.stack.push({
              type: "block-map",
              offset: this.offset,
              indent: this.indent,
              items: [{ start: [this.sourceToken], explicitKey: true }]
            });
          }
          this.onKeyLine = true;
          return;
        case "map-value-ind":
          if (it.explicitKey) {
            if (!it.sep) {
              if (includesToken(it.start, "newline")) {
                Object.assign(it, { key: null, sep: [this.sourceToken] });
              } else {
                const start2 = getFirstKeyStartProps(it.start);
                this.stack.push({
                  type: "block-map",
                  offset: this.offset,
                  indent: this.indent,
                  items: [{ start: start2, key: null, sep: [this.sourceToken] }]
                });
              }
            } else if (it.value) {
              map2.items.push({ start: [], key: null, sep: [this.sourceToken] });
            } else if (includesToken(it.sep, "map-value-ind")) {
              this.stack.push({
                type: "block-map",
                offset: this.offset,
                indent: this.indent,
                items: [{ start, key: null, sep: [this.sourceToken] }]
              });
            } else if (isFlowToken(it.key) && !includesToken(it.sep, "newline")) {
              const start2 = getFirstKeyStartProps(it.start);
              const key = it.key;
              const sep = it.sep;
              sep.push(this.sourceToken);
              delete it.key;
              delete it.sep;
              this.stack.push({
                type: "block-map",
                offset: this.offset,
                indent: this.indent,
                items: [{ start: start2, key, sep }]
              });
            } else if (start.length > 0) {
              it.sep = it.sep.concat(start, this.sourceToken);
            } else {
              it.sep.push(this.sourceToken);
            }
          } else {
            if (!it.sep) {
              Object.assign(it, { key: null, sep: [this.sourceToken] });
            } else if (it.value || atNextItem) {
              map2.items.push({ start, key: null, sep: [this.sourceToken] });
            } else if (includesToken(it.sep, "map-value-ind")) {
              this.stack.push({
                type: "block-map",
                offset: this.offset,
                indent: this.indent,
                items: [{ start: [], key: null, sep: [this.sourceToken] }]
              });
            } else {
              it.sep.push(this.sourceToken);
            }
          }
          this.onKeyLine = true;
          return;
        case "alias":
        case "scalar":
        case "single-quoted-scalar":
        case "double-quoted-scalar": {
          const fs = this.flowScalar(this.type);
          if (atNextItem || it.value) {
            map2.items.push({ start, key: fs, sep: [] });
            this.onKeyLine = true;
          } else if (it.sep) {
            this.stack.push(fs);
          } else {
            Object.assign(it, { key: fs, sep: [] });
            this.onKeyLine = true;
          }
          return;
        }
        default: {
          const bv = this.startBlockValue(map2);
          if (bv) {
            if (bv.type === "block-seq") {
              if (!it.explicitKey && it.sep && !includesToken(it.sep, "newline")) {
                yield* this.pop({
                  type: "error",
                  offset: this.offset,
                  message: "Unexpected block-seq-ind on same line with key",
                  source: this.source
                });
                return;
              }
            } else if (atMapIndent) {
              map2.items.push({ start });
            }
            this.stack.push(bv);
            return;
          }
        }
      }
    }
    yield* this.pop();
    yield* this.step();
  }
  *blockSequence(seq2) {
    const it = seq2.items[seq2.items.length - 1];
    switch (this.type) {
      case "newline":
        if (it.value) {
          const end = "end" in it.value ? it.value.end : void 0;
          const last = Array.isArray(end) ? end[end.length - 1] : void 0;
          if (last?.type === "comment")
            end?.push(this.sourceToken);
          else
            seq2.items.push({ start: [this.sourceToken] });
        } else
          it.start.push(this.sourceToken);
        return;
      case "space":
      case "comment":
        if (it.value)
          seq2.items.push({ start: [this.sourceToken] });
        else {
          if (this.atIndentedComment(it.start, seq2.indent)) {
            const prev = seq2.items[seq2.items.length - 2];
            const end = prev?.value?.end;
            if (Array.isArray(end)) {
              arrayPushArray(end, it.start);
              end.push(this.sourceToken);
              seq2.items.pop();
              return;
            }
          }
          it.start.push(this.sourceToken);
        }
        return;
      case "anchor":
      case "tag":
        if (it.value || this.indent <= seq2.indent)
          break;
        it.start.push(this.sourceToken);
        return;
      case "seq-item-ind":
        if (this.indent !== seq2.indent)
          break;
        if (it.value || includesToken(it.start, "seq-item-ind"))
          seq2.items.push({ start: [this.sourceToken] });
        else
          it.start.push(this.sourceToken);
        return;
    }
    if (this.indent > seq2.indent) {
      const bv = this.startBlockValue(seq2);
      if (bv) {
        this.stack.push(bv);
        return;
      }
    }
    yield* this.pop();
    yield* this.step();
  }
  *flowCollection(fc) {
    const it = fc.items[fc.items.length - 1];
    if (this.type === "flow-error-end") {
      let top2;
      do {
        yield* this.pop();
        top2 = this.peek(1);
      } while (top2?.type === "flow-collection");
    } else if (fc.end.length === 0) {
      switch (this.type) {
        case "comma":
        case "explicit-key-ind":
          if (!it || it.sep)
            fc.items.push({ start: [this.sourceToken] });
          else
            it.start.push(this.sourceToken);
          return;
        case "map-value-ind":
          if (!it || it.value)
            fc.items.push({ start: [], key: null, sep: [this.sourceToken] });
          else if (it.sep)
            it.sep.push(this.sourceToken);
          else
            Object.assign(it, { key: null, sep: [this.sourceToken] });
          return;
        case "space":
        case "comment":
        case "newline":
        case "anchor":
        case "tag":
          if (!it || it.value)
            fc.items.push({ start: [this.sourceToken] });
          else if (it.sep)
            it.sep.push(this.sourceToken);
          else
            it.start.push(this.sourceToken);
          return;
        case "alias":
        case "scalar":
        case "single-quoted-scalar":
        case "double-quoted-scalar": {
          const fs = this.flowScalar(this.type);
          if (!it || it.value)
            fc.items.push({ start: [], key: fs, sep: [] });
          else if (it.sep)
            this.stack.push(fs);
          else
            Object.assign(it, { key: fs, sep: [] });
          return;
        }
        case "flow-map-end":
        case "flow-seq-end":
          fc.end.push(this.sourceToken);
          return;
      }
      const bv = this.startBlockValue(fc);
      if (bv)
        this.stack.push(bv);
      else {
        yield* this.pop();
        yield* this.step();
      }
    } else {
      const parent = this.peek(2);
      if (parent.type === "block-map" && (this.type === "map-value-ind" && parent.indent === fc.indent || this.type === "newline" && !parent.items[parent.items.length - 1].sep)) {
        yield* this.pop();
        yield* this.step();
      } else if (this.type === "map-value-ind" && parent.type !== "flow-collection") {
        const prev = getPrevProps(parent);
        const start = getFirstKeyStartProps(prev);
        fixFlowSeqItems(fc);
        const sep = fc.end.splice(1, fc.end.length);
        sep.push(this.sourceToken);
        const map2 = {
          type: "block-map",
          offset: fc.offset,
          indent: fc.indent,
          items: [{ start, key: fc, sep }]
        };
        this.onKeyLine = true;
        this.stack[this.stack.length - 1] = map2;
      } else {
        yield* this.lineEnd(fc);
      }
    }
  }
  flowScalar(type) {
    if (this.onNewLine) {
      let nl = this.source.indexOf("\n") + 1;
      while (nl !== 0) {
        this.onNewLine(this.offset + nl);
        nl = this.source.indexOf("\n", nl) + 1;
      }
    }
    return {
      type,
      offset: this.offset,
      indent: this.indent,
      source: this.source
    };
  }
  startBlockValue(parent) {
    switch (this.type) {
      case "alias":
      case "scalar":
      case "single-quoted-scalar":
      case "double-quoted-scalar":
        return this.flowScalar(this.type);
      case "block-scalar-header":
        return {
          type: "block-scalar",
          offset: this.offset,
          indent: this.indent,
          props: [this.sourceToken],
          source: ""
        };
      case "flow-map-start":
      case "flow-seq-start":
        return {
          type: "flow-collection",
          offset: this.offset,
          indent: this.indent,
          start: this.sourceToken,
          items: [],
          end: []
        };
      case "seq-item-ind":
        return {
          type: "block-seq",
          offset: this.offset,
          indent: this.indent,
          items: [{ start: [this.sourceToken] }]
        };
      case "explicit-key-ind": {
        this.onKeyLine = true;
        const prev = getPrevProps(parent);
        const start = getFirstKeyStartProps(prev);
        start.push(this.sourceToken);
        return {
          type: "block-map",
          offset: this.offset,
          indent: this.indent,
          items: [{ start, explicitKey: true }]
        };
      }
      case "map-value-ind": {
        this.onKeyLine = true;
        const prev = getPrevProps(parent);
        const start = getFirstKeyStartProps(prev);
        return {
          type: "block-map",
          offset: this.offset,
          indent: this.indent,
          items: [{ start, key: null, sep: [this.sourceToken] }]
        };
      }
    }
    return null;
  }
  atIndentedComment(start, indent) {
    if (this.type !== "comment")
      return false;
    if (this.indent <= indent)
      return false;
    return start.every((st) => st.type === "newline" || st.type === "space");
  }
  *documentEnd(docEnd) {
    if (this.type !== "doc-mode") {
      if (docEnd.end)
        docEnd.end.push(this.sourceToken);
      else
        docEnd.end = [this.sourceToken];
      if (this.type === "newline")
        yield* this.pop();
    }
  }
  *lineEnd(token) {
    switch (this.type) {
      case "comma":
      case "doc-start":
      case "doc-end":
      case "flow-seq-end":
      case "flow-map-end":
      case "map-value-ind":
        yield* this.pop();
        yield* this.step();
        break;
      case "newline":
        this.onKeyLine = false;
      // fallthrough
      case "space":
      case "comment":
      default:
        if (token.end)
          token.end.push(this.sourceToken);
        else
          token.end = [this.sourceToken];
        if (this.type === "newline")
          yield* this.pop();
    }
  }
};

// node_modules/yaml/browser/dist/public-api.js
function parseOptions(options) {
  const prettyErrors = options.prettyErrors !== false;
  const lineCounter = options.lineCounter || prettyErrors && new LineCounter() || null;
  return { lineCounter, prettyErrors };
}
function parseDocument(source, options = {}) {
  const { lineCounter, prettyErrors } = parseOptions(options);
  const parser = new Parser(lineCounter?.addNewLine);
  const composer = new Composer(options);
  let doc = null;
  for (const _doc of composer.compose(parser.parse(source), true, source.length)) {
    if (!doc)
      doc = _doc;
    else if (doc.options.logLevel !== "silent") {
      doc.errors.push(new YAMLParseError(_doc.range.slice(0, 2), "MULTIPLE_DOCS", "Source contains multiple documents; please use YAML.parseAllDocuments()"));
      break;
    }
  }
  if (prettyErrors && lineCounter) {
    doc.errors.forEach(prettifyError(source, lineCounter));
    doc.warnings.forEach(prettifyError(source, lineCounter));
  }
  return doc;
}

// src/utils/policy/builtinPresets.ts
var BUILTIN_PRESETS = {
  // The checkers' own severities. Exists so a file can say so explicitly.
  recommended: `version: 1
`,
  // Rollout mode: report everything, block nothing. For the first weeks in a
  // repo, before anyone has baselined or waived what is already there.
  advisory: `version: 1
rules:
  "*": warn
`,
  // Borderline is a fail, and an expired waiver stops the run.
  strict: `version: 1
rules:
  layout/stage-memory-borderline: block
  layout/pipeline-bubble: block
  serve/memory-over-card: block
  memory/*: block
  budget/*: block
  policy/waiver-expired: block
  policy/waiver-invalid: block
`
};
var RULE_RENAMES = {};

// src/utils/policy/load.ts
function parsePresetRef(raw) {
  const s2 = raw.trim();
  let m = /^neurarch>([a-z0-9-]+)$/.exec(s2);
  if (m) return { kind: "neurarch", raw: s2, name: m[1] };
  m = /^local>(.+)$/.exec(s2);
  if (m) return { kind: "local", raw: s2, path: m[1] };
  m = /^github>([\w.-]+)\/([\w.-]+)(?:\/\/([^#\s]+))?(?:#(\S+))?$/.exec(s2);
  if (m) return { kind: "github", raw: s2, org: m[1], repo: m[2], path: m[3], tag: m[4] };
  return null;
}
var withExt = (p) => /\.(ya?ml|json)$/i.test(p) ? p : `${p}.yml`;
function dirOf(p) {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}
function joinPath(base, rel) {
  if (rel.startsWith("/")) return rel;
  const parts = (base ? `${base}/${rel}` : rel).split("/");
  const out = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return (base.startsWith("/") ? "/" : "") + out.join("/");
}
function parsePolicyText(text2, label) {
  const lc2 = new LineCounter();
  const ydoc = parseDocument(text2, { lineCounter: lc2, prettyErrors: false, uniqueKeys: true });
  if (ydoc.errors.length) {
    return { errors: ydoc.errors.map((e) => `${label}: YAML: ${e.message.split("\n")[0]}${e.linePos?.[0] ? ` (line ${e.linePos[0].line})` : ""}`) };
  }
  const lines = [];
  const ws = ydoc.get("waivers", true);
  if (ws && isSeq(ws)) {
    for (const item of ws.items) {
      const r2 = item?.range;
      lines.push(r2 ? lc2.linePos(r2[0]).line : 0);
    }
  }
  const raw = text2.trim() === "" ? {} : ydoc.toJS();
  const r = readPolicyDoc(raw, lines);
  return r.doc ? r : { errors: r.errors.map((e) => `${label}: ${e}`) };
}
var MAX_DEPTH = 8;
async function collect(doc, origin, ref, baseDir, src, ignore, stack, cache, errors) {
  const out = [];
  for (const e of doc.extends) {
    if (ignore.has(e)) continue;
    const pr = parsePresetRef(e);
    if (!pr) {
      errors.push(`${ref}: cannot read preset reference ${JSON.stringify(e)}`);
      continue;
    }
    const key = pr.kind === "local" ? `local>${joinPath(baseDir, pr.path)}` : pr.raw;
    if (stack.includes(key)) {
      errors.push(`${ref}: preset cycle ${[...stack, key].join(" -> ")}`);
      continue;
    }
    if (stack.length >= MAX_DEPTH) {
      errors.push(`${ref}: presets nest deeper than ${MAX_DEPTH}`);
      continue;
    }
    let child = cache.get(key);
    let childDir = baseDir;
    if (pr.kind === "local") childDir = dirOf(joinPath(baseDir, pr.path));
    if (!child) {
      let text2;
      try {
        if (pr.kind === "neurarch") {
          text2 = BUILTIN_PRESETS[pr.name];
          if (text2 == null) {
            errors.push(`${ref}: no built-in preset ${pr.raw} (built in: ${Object.keys(BUILTIN_PRESETS).map((n) => `neurarch>${n}`).join(", ")})`);
            continue;
          }
        } else if (pr.kind === "local") {
          text2 = await src.readLocal(joinPath(baseDir, withExt(pr.path)));
        } else {
          const paths = pr.path ? [withExt(pr.path)] : ["default.yml", ".neurarch.yml"];
          let lastErr;
          for (const p of paths) {
            try {
              text2 = await src.fetchGithub({ org: pr.org, repo: pr.repo, path: p, tag: pr.tag });
              break;
            } catch (err) {
              lastErr = err;
            }
          }
          if (text2 == null) throw lastErr ?? new Error("not found");
        }
      } catch (err) {
        errors.push(`${ref}: cannot read preset ${pr.raw}: ${err?.message ?? err}`);
        continue;
      }
      const parsed = parsePolicyText(text2, pr.raw);
      if (!parsed.doc) {
        errors.push(...parsed.errors);
        continue;
      }
      child = parsed.doc;
      cache.set(key, child);
    }
    const childOrigin = pr.kind === "local" ? { kind: "preset", preset: pr.raw, file: joinPath(baseDir, withExt(pr.path)) } : { kind: "preset", preset: pr.raw };
    out.push(...await collect(child, childOrigin, pr.raw, childDir, src, ignore, [...stack, key], cache, errors));
  }
  out.push({ doc, origin, ref });
  return out;
}
async function loadPolicy(text2, file, src) {
  const root = parsePolicyText(text2, file);
  if (!root.doc) return { errors: root.errors, findings: [] };
  const errors = [];
  const chain = await collect(root.doc, { kind: "policy", file }, file, dirOf(file), src, new Set(root.doc.ignore_presets), [file], /* @__PURE__ */ new Map(), errors);
  if (errors.length) return { errors, findings: [] };
  return mergeChain(chain, file);
}
function mergeChain(chain, file) {
  const findings = [];
  const policy = { version: 1, defaults: {}, rules: {}, budget: {}, engines: [], waivers: [], renamed_rules: { ...RULE_RENAMES }, presets: [], file };
  for (const { doc, origin, ref } of chain) {
    if (origin.kind === "preset") policy.presets.push(ref);
    Object.assign(policy.defaults, doc.defaults);
    Object.assign(policy.rules, doc.rules);
    Object.assign(policy.budget, doc.budget);
    if (doc.engines) policy.engines = [...doc.engines];
    Object.assign(policy.renamed_rules, doc.renamed_rules);
    for (const w of doc.waivers) policy.waivers.push(waiverFromDoc(w, origin));
  }
  const rename = (id, where2, line) => {
    const to = policy.renamed_rules[id];
    if (!to || to === id) return id;
    findings.push({ checker: "policy", rule: "policy/rule-renamed", severity: "info", title: `${id} is now ${to}`, detail: `${where2} names ${id}, which was renamed; it is applied as ${to}.`, fix: `Write ${to} in ${where2}.`, path: file, line });
    return to;
  };
  const rules = {};
  for (const [k, v] of Object.entries(policy.rules)) rules[rename(k, "rules")] = v;
  policy.rules = rules;
  for (const w of policy.waivers) w.rule = rename(w.rule, w.origin.kind === "policy" ? "a waiver" : `a waiver from ${w.origin.preset}`, w.origin.line);
  for (const id of [...Object.keys(policy.rules), ...policy.waivers.map((w) => w.rule)]) {
    const ns = id.split("/")[0];
    if (id !== "*" && !CHECKERS.includes(ns)) {
      findings.push({ checker: "policy", rule: "policy/unknown-rule", severity: "warn", title: `${id}: no checker reports under \`${ns}/\``, detail: `Known namespaces: ${CHECKERS.join(", ")}.`, fix: "Fix the rule id; as written it matches nothing.", path: file });
    }
  }
  return { policy, errors: [], findings };
}

// src/utils/policy/hash.ts
var OFFSET = 0xcbf29ce484222325n;
var PRIME = 0x100000001b3n;
var MASK = (1n << 64n) - 1n;
function stableHash(s2) {
  let h = OFFSET;
  const bytes = new TextEncoder().encode(s2);
  for (const b of bytes) {
    h ^= BigInt(b);
    h = h * PRIME & MASK;
  }
  return h.toString(16).padStart(16, "0");
}

// src/utils/policy/waivers.ts
var DEFAULT_WAIVER_DAYS = 30;
var today = (now) => now.toISOString().slice(0, 10);
function addDays(date, days) {
  const d = /* @__PURE__ */ new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function waiverKey(w) {
  return stableHash([w.rule, w.model ?? "", w.path ?? "", w.cluster ?? "", w.origin.kind, w.origin.file ?? w.origin.preset ?? ""].join("\0"));
}
function where(w) {
  if (w.origin.kind === "inline") return `${w.origin.file}:${w.origin.line}`;
  if (w.origin.kind === "preset") return `preset ${w.origin.preset}`;
  return `${w.origin.file ?? ".neurarch.yml"}${w.origin.line ? `:${w.origin.line}` : ""}`;
}
function scopeText(w) {
  const s2 = [w.model && `model ${w.model}`, w.path && `path ${w.path}`, w.cluster && `cluster ${w.cluster}`].filter(Boolean);
  return s2.length ? s2.join(", ") : "everywhere";
}
function policyFinding(w, rule, severity, title, detail, fix) {
  return {
    checker: "policy",
    rule,
    severity,
    title,
    detail,
    fix,
    path: w.origin.kind === "preset" ? void 0 : w.origin.file,
    line: w.origin.line
  };
}
function resolveWaivers(inputs, deps) {
  const now = today(deps.now());
  const findings = [];
  const waivers = [];
  for (const w of inputs) {
    const key = waiverKey(w);
    const problems = [];
    let created;
    let createdSource = "written";
    if (w.created != null && !isValidDate(w.created)) problems.push(`created ${JSON.stringify(w.created)} is not a YYYY-MM-DD date`);
    if (isValidDate(w.created)) created = w.created;
    if (!created) {
      const b = deps.createdFromBlame?.(w);
      if (isValidDate(b ?? void 0)) {
        created = b;
        createdSource = "git-blame";
      }
    }
    if (!created) {
      const f = deps.firstSeen?.(key);
      if (isValidDate(f ?? void 0)) {
        created = f;
        createdSource = "first-seen";
      }
    }
    if (!created) {
      created = now;
      createdSource = "today";
      deps.recordFirstSeen?.(key, now);
    }
    let expires;
    let expiresSource = "written";
    if (isValidDate(w.expires) && (w.expires >= created || createdSource !== "written")) {
      expires = w.expires;
    } else {
      expires = addDays(created, DEFAULT_WAIVER_DAYS);
      expiresSource = "defaulted";
      const why = w.expires == null ? "has no expiry" : !DATE.test(w.expires) || !isValidDate(w.expires) ? `has an expiry ${JSON.stringify(w.expires)} that is not a YYYY-MM-DD date` : `expires ${w.expires}, before it was created (${created})`;
      findings.push(policyFinding(
        w,
        "policy/waiver-expiry-defaulted",
        "info",
        `Waiver for ${w.rule} ${why}: it applies until ${expires} (created + ${DEFAULT_WAIVER_DAYS} days)`,
        `Written at ${where(w)}; created ${created} (${createdSource === "written" ? "as written" : createdSource === "git-blame" ? "from git blame" : createdSource === "first-seen" ? "first seen by a run" : "today, now recorded"}). A waiver never applies forever.`,
        `Write \`expires: ${expires}\` (or another date) on the waiver.`
      ));
    }
    if (!w.owner?.trim()) problems.push("no owner");
    if (!w.reason?.trim()) problems.push("no reason");
    const invalid = !w.owner?.trim() || !w.reason?.trim() ? problems.filter((p) => p === "no owner" || p === "no reason").join(" and ") : void 0;
    if (problems.length) {
      findings.push(policyFinding(
        w,
        "policy/waiver-invalid",
        "warn",
        `Waiver for ${w.rule} at ${where(w)}: ${problems.join("; ")}${invalid ? "; it does not apply" : ""}`,
        invalid ? "A waiver needs an owner (who renews or removes it) and a reason (why the finding is accepted). Without them it is ignored and the finding it covered still counts." : "The date was ignored and the next source was used.",
        invalid ? "Add `owner:` and `reason:` to the waiver." : "Write the date as YYYY-MM-DD."
      ));
    }
    const expired = now > expires;
    if (expired && !invalid) {
      findings.push(policyFinding(
        w,
        "policy/waiver-expired",
        "warn",
        `Waiver for ${w.rule} (${scopeText(w)}) expired on ${expires}`,
        `Owner ${w.owner}; reason: ${w.reason}. Written at ${where(w)}. The findings it covered count again.`,
        `Renew it with a new \`expires:\` if the reason still holds, or remove it.`
      ));
    }
    waivers.push({ ...w, created, createdSource, expires, expiresSource, invalid, expired, key });
  }
  return { waivers, findings };
}
function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}
var globMatch = (glob, value) => glob == null || glob === "*" || glob === "**" || value != null && globToRegExp(glob).test(value);
function ruleMatches(waiverRule, rule) {
  if (waiverRule === rule) return true;
  if (waiverRule.endsWith("/*")) return rule.startsWith(waiverRule.slice(0, -1));
  return false;
}
function matchWaiver(waivers, f, ctx) {
  if (f.rule.startsWith("policy/")) return void 0;
  const model = f.model ?? ctx.model;
  const path = f.path ?? ctx.path;
  return waivers.find((w) => {
    if (w.invalid || w.expired) return false;
    if (!ruleMatches(w.rule, f.rule)) return false;
    if (w.origin.kind === "inline" && w.origin.file !== path) return false;
    return globMatch(w.model, model) && globMatch(w.path, path) && globMatch(w.cluster, ctx.cluster);
  });
}

// src/utils/policy/inline.ts
var LINE = /(?:^|\s)(?:#|\/\/|--)\s*neurarch-ignore\s*:\s*(\S+)(.*)$/i;
var PAIR2 = /([a-z_]+)\s*=\s*("([^"]*)"|'([^']*)'|(\S+))/gi;
function parseInlineWaivers(text2, file) {
  const waivers = [];
  const problems = [];
  text2.split(/\r\n|\r|\n/).forEach((src, i) => {
    const m = LINE.exec(src);
    if (!m) return;
    const line = i + 1;
    const rules = m[1].split(",").map((r) => r.trim()).filter(Boolean);
    const bad = rules.filter((r) => !RULE_KEY.test(r) || r === "*");
    if (!rules.length || bad.length) {
      problems.push({ line, message: `neurarch-ignore names ${bad.length ? bad.map((b) => JSON.stringify(b)).join(", ") : "no rule"}; write checker/rule (a bare * is not accepted inline)` });
      return;
    }
    const kv = {};
    for (const p of m[2].matchAll(PAIR2)) kv[p[1].toLowerCase()] = p[3] ?? p[4] ?? p[5];
    const unknown = Object.keys(kv).filter((k) => !["reason", "owner", "expires", "created", "model", "cluster"].includes(k));
    if (unknown.length) problems.push({ line, message: `neurarch-ignore: unknown key ${unknown.join(", ")} (reason, owner, expires, created, model, cluster)` });
    for (const rule of rules) {
      waivers.push({
        rule,
        reason: kv.reason,
        owner: kv.owner,
        expires: kv.expires,
        created: kv.created,
        model: kv.model,
        cluster: kv.cluster,
        origin: { kind: "inline", file, line }
      });
    }
  });
  return { waivers, problems };
}

// src/utils/policy/baseline.ts
var BASELINE_PATH = ".neurarch/baseline.json";
function findingFingerprint(f) {
  const title = f.title.replace(/\d+(?:[.,]\d+)*/g, "#").replace(/\s+/g, " ").trim();
  return stableHash(["neurarchFinding/v1", f.checker, f.rule, f.model ?? "", f.path ?? "", title].join("\0"));
}
function readBaseline(text2) {
  let j;
  try {
    j = JSON.parse(text2);
  } catch (e) {
    return { error: `not JSON: ${e.message}` };
  }
  const b = j;
  if (!b || b.version !== 1 || !Array.isArray(b.findings)) return { error: "not a neurarch baseline (expected version 1 and a findings list)" };
  if (!b.findings.every((e) => e && typeof e.fingerprint === "string" && typeof e.rule === "string")) return { error: "a baseline entry has no fingerprint or rule" };
  return { baseline: b };
}
var scopeOf = (e) => `${e.checker}\0${e.model ?? ""}\0${e.path ?? ""}`;
function mergeBaseline(prev, findings, scopes, date) {
  const ran = /* @__PURE__ */ new Set([...scopes.map(scopeOf), ...findings.map(scopeOf)]);
  const kept = (prev?.findings ?? []).filter((e) => !ran.has(scopeOf(e)));
  const seen = /* @__PURE__ */ new Set();
  const added = [];
  for (const f of findings) {
    const fingerprint = findingFingerprint(f);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    added.push({ fingerprint, rule: f.rule, checker: f.checker, ...f.model ? { model: f.model } : {}, ...f.path ? { path: f.path } : {}, title: f.title });
  }
  const all = [...kept, ...added].sort((a, b) => scopeOf(a).localeCompare(scopeOf(b)) || a.rule.localeCompare(b.rule) || a.fingerprint.localeCompare(b.fingerprint));
  return { version: 1, tool: "neurarch", updated: date, findings: all };
}
function baselineSet(b) {
  return new Set((b?.findings ?? []).map((e) => e.fingerprint));
}

// src/utils/policy/adapters.ts
function norm(sev) {
  return sev === "block" || sev === "error" ? "block" : sev === "warn" || sev === "warning" ? "warn" : "info";
}
function carry(checker, fs, ctx) {
  return (fs ?? []).map((f) => ({
    checker,
    rule: `${checker}/${f.rule}`,
    severity: norm(f.severity),
    title: f.title,
    ...f.detail ? { detail: f.detail } : {},
    ...f.fix ? { fix: f.fix } : {},
    model: ctx.model,
    path: ctx.path
  }));
}
var fromLayout = (report, ctx) => carry("layout", report.findings, ctx);
var fromServe = (report, ctx) => carry("serve", report.findings, ctx);
var fromDataFit = (report, ctx) => carry("data-fit", report.findings, ctx);
function fromLint(fs, ctx) {
  return (fs ?? []).filter((f) => f.severity === "block" || f.severity === "warn" || f.severity === "info").map((f) => ({ checker: "lint", rule: `lint/${f.rule}`, severity: norm(f.severity), title: f.message, model: ctx.model, path: ctx.path }));
}
function fromChangeGate(gate, ctx) {
  if (!gate) return [];
  const slug2 = (f) => f.rule ?? (f.title.includes("allow_gpu") ? "gpu-not-allowed" : f.title.includes("does not run") ? "base-does-not-run" : "gate");
  const one = (f, severity) => ({
    checker: "change",
    rule: `change/${slug2(f)}`,
    severity,
    title: f.title.replace(/^change:\s*/, ""),
    ...f.detail ? { detail: f.detail } : {},
    model: ctx.model,
    path: ctx.path
  });
  return [...(gate.blockers ?? []).map((f) => one(f, "block")), ...(gate.warnings ?? []).map((f) => one(f, "warn"))];
}
function cardMatches(allowed, card) {
  const toks = (s2) => s2.toLowerCase().replace(/:\d+$/, "").split(/[^a-z0-9]+/).filter(Boolean);
  const a = toks(allowed);
  const c = toks(card);
  if (!a.length || a.length > c.length) return false;
  return a.every((t, i) => t === c[i] || /^\d/.test(t) && c[i].startsWith(t));
}
function resolveCard(name, cards) {
  if (!name) return void 0;
  const hits = cards.filter((c) => cardMatches(name, c.name) || c.id != null && cardMatches(name, c.id));
  return hits.length === 1 ? hits[0] : void 0;
}
function memoryFindings(plan, opts, ctx) {
  const peak = plan.peakGb;
  if (peak == null || !Number.isFinite(peak) || peak <= 0) return [];
  const h = opts.headroom ?? 1.15;
  const need = peak * h;
  const upper = plan.upperGb != null && plan.upperGb > 0 ? plan.upperGb * h : null;
  const gb = (x) => `${x.toFixed(1)} GB`;
  const out = [];
  const base = { checker: "memory", model: ctx.model, path: ctx.path };
  const card = resolveCard(opts.gpu, opts.cards);
  if (card) {
    if (need > card.gb) {
      out.push({
        ...base,
        rule: `memory/${plan.kind}-peak-over-card`,
        severity: "block",
        title: `${plan.kind === "training" ? "Training" : "Inference"} peak ${gb(need)} (${gb(peak)} x ${h} headroom) does not fit ${card.name}`,
        detail: `The ${plan.kind} peak is derived from the config, not measured.`,
        fix: plan.kind === "training" ? "Lower the batch, enable activation checkpointing, shard (FSDP / ZeRO-3), or use a larger card." : "Lower the batch or context, quantize the weights, or use a larger card."
      });
    } else if (upper != null && upper > card.gb) {
      out.push({
        ...base,
        rule: `memory/${plan.kind}-peak-borderline`,
        severity: "warn",
        title: `${plan.kind === "training" ? "Training" : "Inference"} peak fits ${card.name} at the estimate (${gb(need)}) but not at the upper bound (${gb(upper)})`,
        detail: "The upper bound is the estimate times the held-out calibration multiplier.",
        fix: "Measure one step at this batch before reserving."
      });
    }
  } else if (opts.fleet?.length) {
    const fleet = opts.fleet.map((f) => resolveCard(f, opts.cards)).filter((c) => !!c);
    if (fleet.length && !fleet.some((c) => need <= c.gb)) {
      out.push({
        ...base,
        rule: `memory/${plan.kind}-peak-over-fleet`,
        severity: "block",
        title: `No card in the fleet holds the ${plan.kind} peak of ${gb(need)} (${fleet.map((c) => c.name).join(", ")})`,
        detail: "The fleet is `defaults.cards` in the policy file.",
        fix: "Shard the job across cards, lower the batch, or change the fleet."
      });
    }
  }
  return out;
}
function budgetFindings(policy, facts, ctx) {
  if (!policy) return [];
  const out = [];
  const b = policy.budget;
  const human = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : String(Math.round(n));
  for (const f of facts) {
    const base = { checker: "budget", model: f.model ?? ctx.model, path: ctx.path, ref: f.ref };
    if (b.max_params != null && f.params != null && f.params > b.max_params) {
      out.push({ ...base, rule: "budget/max-params", severity: "block", title: `${human(f.params)} parameters, over the ${human(b.max_params)} line`, detail: "budget.max_params in the policy file.", fix: "Use a smaller model, or raise the line in the policy with a reason in the commit." });
    }
    if (b.max_cost_per_run_usd != null && f.estCostUsd != null && f.estCostUsd > b.max_cost_per_run_usd) {
      out.push({ ...base, rule: "budget/max-cost-per-run", severity: "block", title: `One run is quoted at $${f.estCostUsd.toFixed(2)}, over the $${b.max_cost_per_run_usd.toFixed(2)} line`, detail: "budget.max_cost_per_run_usd in the policy file; the quote is at list price.", fix: "Train on less data, a cheaper card, or fewer epochs; or raise the line." });
    }
    if (b.cards_allowed?.length) {
      for (const c of f.cards ?? []) {
        if (!b.cards_allowed.some((a) => cardMatches(a, c))) {
          out.push({ ...base, rule: "budget/card-not-allowed", severity: "block", title: `${c} is not an allowed card (${b.cards_allowed.join(", ")})`, detail: "budget.cards_allowed in the policy file.", fix: `Request one of ${b.cards_allowed.join(", ")}.` });
        }
      }
    }
    if (policy.engines.length && f.engine && !policy.engines.includes(f.engine)) {
      out.push({ ...base, rule: "budget/engine-not-allowed", severity: "block", title: `${f.engine} is not an allowed serving engine (${policy.engines.join(", ")})`, detail: "`engines` in the policy file.", fix: `Serve with ${policy.engines.join(" or ")}.` });
    }
  }
  return out;
}

// src/utils/policy/evaluate.ts
function levelFor(rules, f) {
  if (!rules) return f.severity;
  if (rules[f.rule]) return rules[f.rule];
  if (f.severity === "info") return "info";
  const ns = `${f.rule.split("/")[0]}/*`;
  return rules[ns] ?? rules["*"] ?? f.severity;
}
function evaluate(input, deps) {
  const { policy, ctx } = input;
  const budget = budgetFindings(policy, input.facts ?? [], ctx);
  const resolved = resolveWaivers([...policy?.waivers ?? [], ...input.inline ?? []], deps);
  const all = [...input.findings, ...budget, ...input.policyFindings ?? [], ...resolved.findings];
  const known = baselineSet(input.baseline);
  const judged = all.map((f) => {
    const effective = levelFor(policy?.rules, f);
    const w = effective === "off" ? void 0 : matchWaiver(resolved.waivers, f, ctx);
    const fingerprint = findingFingerprint({ ...f, model: f.model ?? ctx.model, path: f.path ?? ctx.path });
    const baseline = input.baseline && !f.rule.startsWith("policy/") ? known.has(fingerprint) ? "existing" : "new" : void 0;
    return {
      ...f,
      effective,
      fingerprint,
      ...w ? { waiver: { owner: w.owner, reason: w.reason, expires: w.expires, kind: w.origin.kind, file: w.origin.file, line: w.origin.line } } : {},
      ...baseline ? { baseline } : {},
      gates: effective === "block" && !w && baseline !== "existing"
    };
  });
  const counts = {
    gating: judged.filter((j) => j.gates).length,
    waived: judged.filter((j) => j.waiver).length,
    existing: judged.filter((j) => j.baseline === "existing").length,
    off: judged.filter((j) => j.effective === "off").length,
    total: judged.length
  };
  return { judged, waivers: resolved.waivers, exitCode: counts.gating ? 1 : 0, counts };
}

// src/utils/policy/anchor.ts
var KEYS = [
  [/(^|\/)tp-|tensor/, ["--tp", "-tp", "--tensor-parallel-size", "tensor_parallel_size", "tensor_model_parallel_size", "--tp-size", "tp_size", "tp:"]],
  [/(^|\/)(pp-|layers-per-stage|interleaved|pipeline|stage-|uneven-default-split|tied-head)/, ["--pp", "-pp", "--pipeline-parallel-size", "pipeline_parallel_size", "pipeline_model_parallel_size", "pp_size", "pp:", "--layers"]],
  [/(^|\/)(ep-|moe-)/, ["--ep", "--expert-parallel-size", "--enable-expert-parallel", "expert_parallel_size", "expert_model_parallel_size", "ep_size", "ep:"]],
  [/(^|\/)cp-/, ["--cp", "--context-parallel-size", "context_parallel_size", "cp:"]],
  [/(^|\/)(world|gpus-idle|dp-)/, ["--gpus", "--nodes", "--ntasks", "--gres", "gpus:", "num_nodes", "accelerators", "--dp", "data_parallel_size"]],
  [/batch/, ["--global-batch", "global_batch_size", "--micro", "micro_batch_size", "per_device_train_batch_size", "batch", "gradient_accumulation_steps"]],
  [/(^|\/)(context-|rope-|seq-over)/, ["--max-model-len", "max_model_len", "--context-length", "--ctx-size", "-c ", "max_position_embeddings", "seq_len", "max_seq_length", "--seq-len", "rope_scaling"]],
  [/(quant|bf16|dtype)/, ["--quantization", "-q ", "--dtype", "torch_dtype", "quantization", "load_in_"]],
  [/(template|tool|reasoning)/, ["--chat-template", "--tool-call-parser", "--reasoning-parser", "--enable-auto-tool-choice", "chat_template"]],
  [/sampler/, ["temperature", "top_p", "top_k", "--sampling", "generation_config"]],
  [/(memory|kv-|weights-over)/, ["--gpu-memory-utilization", "--mem-fraction-static", "--gres", "accelerators", "--gpu", "gpu:", "batch", "--max-num-seqs"]],
  [/tokenizer/, ["tokenizer", "vocab_size", "added_tokens"]],
  [/labels/, ["num_labels", "label", "classes"]],
  [/(image|channels)/, ["image_size", "num_channels", "channels", "resolution"]],
  [/card-not-allowed/, ["--gres", "accelerators", "--gpu", "gpu:", "instance_type"]],
  [/engine/, ["vllm", "sglang", "llama-server", "llama.cpp"]],
  [/(max-cost|max-params)/, ["--data", "hours", "model", "num_train_epochs"]]
];
function keysFor(rule) {
  const out = [];
  for (const [re, keys] of KEYS) if (re.test(rule)) out.push(...keys);
  return out;
}
function parseChangedLines(input) {
  const out = /* @__PURE__ */ new Map();
  const add = (p, a, b) => {
    if (!out.has(p)) out.set(p, /* @__PURE__ */ new Set());
    for (let i = a; i <= b; i++) out.get(p).add(i);
  };
  if (/^(diff --git |--- |\+\+\+ )/m.test(input)) {
    let file = null;
    for (const line of input.split(/\r?\n/)) {
      const f = /^\+\+\+ (?:b\/)?(.+?)\s*$/.exec(line);
      if (f) {
        file = f[1] === "/dev/null" ? null : f[1];
        continue;
      }
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (h && file) {
        const start = Number(h[1]);
        const count2 = h[2] == null ? 1 : Number(h[2]);
        if (count2 > 0) add(file, start, start + count2 - 1);
      }
    }
    return out;
  }
  for (const part of input.split(/[\s;]+/).filter(Boolean)) {
    const m = /^(.+):([\d,-]+)$/.exec(part);
    if (!m) continue;
    for (const r of m[2].split(",").filter(Boolean)) {
      const [a, b] = r.split("-").map(Number);
      if (Number.isInteger(a)) add(m[1], a, Number.isInteger(b) ? b : a);
    }
  }
  return out;
}
function anchorLine(rule, model, text2, changed) {
  if (!text2) return { line: 1, why: "top" };
  const lines = text2.split(/\r\n|\r|\n/);
  const keys = keysFor(rule).map((k) => k.toLowerCase());
  const waiverLine = (l) => /neurarch-ignore/i.test(l);
  const namesKey = (l) => {
    const s2 = l.toLowerCase();
    return !waiverLine(l) && keys.some((k) => s2.includes(k));
  };
  const namesModel = (l) => !!model && !waiverLine(l) && l.includes(model);
  const idx = (pred) => {
    const i = lines.findIndex((l, i2) => pred(l, i2 + 1));
    return i < 0 ? null : i + 1;
  };
  if (changed?.size) {
    const a = idx((l, n) => changed.has(n) && namesKey(l)) ?? idx((l, n) => changed.has(n) && namesModel(l));
    if (a) return { line: a, why: "changed-names-key" };
    const b = [...changed].filter((n) => n >= 1 && n <= lines.length).sort((x, y) => x - y)[0];
    if (b) return { line: b, why: "changed" };
  }
  const c = keys.length ? idx((l) => namesKey(l)) : null;
  if (c) return { line: c, why: "names-key" };
  const d = idx((l) => namesModel(l));
  if (d) return { line: d, why: "names-model" };
  return { line: 1, why: "top" };
}

// src/utils/policy/sarifFingerprint.ts
var tab = "	".charCodeAt(0);
var space = " ".charCodeAt(0);
var lf = "\n".charCodeAt(0);
var cr = "\r".charCodeAt(0);
var EOF = 65535;
var BLOCK_SIZE = 100;
var MOD = 37n;
var i64 = (x) => BigInt.asIntN(64, x);
function computeFirstMod() {
  let firstMod = 1n;
  for (let i = 0; i < BLOCK_SIZE; i++) firstMod = i64(firstMod * MOD);
  return firstMod;
}
var FIRST_MOD = computeFirstMod();
function hashLines(text2, callback) {
  const window = Array(BLOCK_SIZE).fill(0);
  const lineNumbers = Array(BLOCK_SIZE).fill(-1);
  let hashRaw = 0n;
  let index = 0;
  let lineNumber = 0;
  let lineStart = true;
  let prevCR = false;
  const hashCounts = {};
  const outputHash = () => {
    const hashValue = BigInt.asUintN(64, hashRaw).toString(16);
    hashCounts[hashValue] = (hashCounts[hashValue] ?? 0) + 1;
    callback(lineNumbers[index], `${hashValue}:${hashCounts[hashValue]}`);
    lineNumbers[index] = -1;
  };
  const updateHash = (current) => {
    const begin = window[index];
    window[index] = current;
    hashRaw = i64(i64(MOD * hashRaw) + BigInt(current) - i64(FIRST_MOD * BigInt(begin)));
    index = (index + 1) % BLOCK_SIZE;
  };
  const processCharacter = (ch) => {
    let current = ch;
    if (current === space || current === tab || prevCR && current === lf) {
      prevCR = false;
      return;
    }
    if (current === cr) {
      current = lf;
      prevCR = true;
    } else {
      prevCR = false;
    }
    if (lineNumbers[index] !== -1) outputHash();
    if (lineStart) {
      lineStart = false;
      lineNumber++;
      lineNumbers[index] = lineNumber;
    }
    if (current === lf) lineStart = true;
    updateHash(current);
  };
  for (let i = 0; i < text2.length; ++i) processCharacter(text2.charCodeAt(i));
  processCharacter(EOF);
  for (let i = 0; i < BLOCK_SIZE; i++) {
    if (lineNumbers[index] !== -1) outputHash();
    updateHash(0);
  }
}
function lineHash(text2, line) {
  let out;
  hashLines(text2, (n, h) => {
    if (n === line) out = h;
  });
  return out;
}
function allLineHashes(text2) {
  const m = /* @__PURE__ */ new Map();
  hashLines(text2, (n, h) => m.set(n, h));
  return m;
}

// src/utils/policy/pinCheck.ts
var RENOVATE_PRESET_URL = "https://www.neurarch.com/changes-feeds/renovate/preset.json";
var CHANGE_FEEDS_URL = "https://www.neurarch.com/changes-feeds/";
var PIN_RULE_META = {
  "pin/hf-unpinned": { code: "NX-PIN-001", severity: "warn", bandit: "B615", summary: "A Hugging Face download names a repo and no revision, so it loads whatever main is on the day it runs." },
  "pin/hf-floating-revision": { code: "NX-PIN-002", severity: "warn", bandit: "B615", summary: "A Hugging Face download names a branch or tag (main, v1.0, refs/pr/1), which can be moved, instead of a commit." },
  "pin/hf-unpinned-dynamic": { code: "NX-PIN-003", severity: "info", bandit: "B615", summary: "A Hugging Face download takes its repo id from a variable and has no revision; if the value is a Hub id, it is not pinned." }
};
var KEEP_PINNED = false;
var HEX7 = /^[0-9a-fA-F]{7,}$/;
var HUB_ID = /^[A-Za-z0-9][\w.-]*(?:\/[\w.-]+)?$/;
var LOCAL = /^(?:\.{1,2}\/|\/|~)/;
var isPinnedRevision = (rev) => HEX7.test(rev);
var looksLocal = (s2) => LOCAL.test(s2) || (s2.match(/\//g)?.length ?? 0) >= 2 || /\\/.test(s2);
function pinFileKind(path) {
  const base = path.split("/").pop() ?? path;
  if (/\.py$/i.test(base)) return "python";
  if (/\.ipynb$/i.test(base)) return "notebook";
  if (/\.ya?ml$/i.test(base)) return "yaml";
  if (/\.(sh|bash|zsh|slurm|sbatch)$/i.test(base) || /^Dockerfile/i.test(base) || /\.dockerfile$/i.test(base)) return "shell";
  if (/^Modelfile(?:[.-][\w.-]+)?$/.test(base) || /\.modelfile$/i.test(base)) return "modelfile";
  return null;
}
var NOT_A_CONFIG_JSON = /^(config|generation_config|preprocessor_config|processor_config|tokenizer|tokenizer_config|special_tokens_map|added_tokens|vocab|package|package-lock|composer|tsconfig[\w.-]*|jsconfig|\.?eslintrc|renovate|lerna|turbo|vercel|manifest|[\w.-]+\.schema)\.json$/i;
function refFileKind(path) {
  const base = path.split("/").pop() ?? path;
  if (base === "adapter_config.json") return "adapter";
  if (/\.json$/i.test(base)) return NOT_A_CONFIG_JSON.test(base) ? null : "json-config";
  return pinFileKind(path);
}
var CONFIG_MODEL_KEYS = /* @__PURE__ */ new Set(["model_path", "model_name_or_path", "base_model", "pretrained_model_name_or_path", "model_id", "reward_model", "reward_model_path", "teacher_model", "ref_model", "policy_model"]);
var CONFIG_REVISION_KEYS = ["revision", "model_revision"];
function scanConfigJson(text2, path) {
  if (text2.length > 2e6) return [];
  let c;
  try {
    c = JSON.parse(text2);
  } catch {
    return [];
  }
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const visit3 = (node, depth) => {
    if (depth > 8 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const x of node) visit3(x, depth + 1);
      return;
    }
    const o = node;
    for (const [k, v] of Object.entries(o)) {
      if (CONFIG_MODEL_KEYS.has(k) && typeof v === "string" && v.includes("/") && !looksLocal(v) && HUB_ID.test(v) && !seen.has(`${k}|${v}`)) {
        seen.add(`${k}|${v}`);
        const revKey = CONFIG_REVISION_KEYS.find((r) => typeof o[r] === "string" && o[r]);
        const rev = revKey ? o[revKey] : void 0;
        const at2 = text2.search(new RegExp(`"${k}"\\s*:\\s*"${v.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"`));
        const line = at2 < 0 ? 1 : text2.slice(0, at2).split("\n").length;
        const pinned = !!rev && /^[0-9a-f]{40}$/.test(rev);
        out.push({ rule: rev ? "pin/hf-floating-revision" : "pin/hf-unpinned", path, line, api: `${k}:`, repo: v, repoType: "model", revision: rev, syntax: "json", via: "config", ...pinned ? { pinned: true } : {} });
      } else visit3(v, depth + 1);
    }
  };
  visit3(c, 0);
  return out;
}
function engineIn(text2) {
  const v = /vllm\/vllm-openai:v?(\d+\.\d+(?:\.\d+)?)/.exec(text2) ?? /\bvllm(?:\[[\w,]+\])?==(\d+\.\d+(?:\.\d+)?)/.exec(text2) ?? /(?<!lmcache\/)vllm-openai:v?(\d+\.\d+(?:\.\d+)?)/.exec(text2) ?? /repository:\s*["']?(?:docker\.io\/)?vllm\/vllm-openai["']?\s*\n\s*tag:\s*["']?v?(\d+\.\d+(?:\.\d+)?)/.exec(text2);
  if (v) return { name: "vllm", version: v[1] };
  const sg = /lmsysorg\/sglang:v?(\d+\.\d+(?:\.\d+)?)/.exec(text2) ?? /\bsglang(?:\[[\w,]+\])?==(\d+\.\d+(?:\.\d+)?)/.exec(text2);
  if (sg) return { name: "sglang", version: sg[1] };
  if (/\bvllm serve\b|vllm\.entrypoints|vllm\/vllm-openai/.test(text2)) return { name: "vllm" };
  if (/sglang\.launch_server|lmsysorg\/sglang/.test(text2)) return { name: "sglang" };
  return void 0;
}
function scanAdapterConfig(text2, path) {
  let c;
  try {
    c = JSON.parse(text2);
  } catch {
    return [];
  }
  if (!c || typeof c !== "object") return [];
  const o = c;
  const base = o.base_model_name_or_path;
  if (typeof base !== "string" || !base.includes("/") || looksLocal(base) || !HUB_ID.test(base)) return [];
  const rev = typeof o.revision === "string" && o.revision ? o.revision : void 0;
  const at2 = text2.search(/"base_model_name_or_path"\s*:/);
  const line = at2 < 0 ? 1 : text2.slice(0, at2).split("\n").length;
  const pinned = !!rev && /^[0-9a-f]{40}$/.test(rev);
  return [{ rule: rev ? "pin/hf-floating-revision" : "pin/hf-unpinned", path, line, api: "adapter_config.json", repo: base, repoType: "model", revision: rev, syntax: "json", ...pinned ? { pinned } : {}, edge: "adapter-base" }];
}
function pyTokens(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === "#") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === " " || ch === "	" || ch === "\n" || ch === "\r" || ch === "\\" || ch === "\f") {
      i++;
      continue;
    }
    const pm = /^([rRbBuUfF]{0,2})(['"])/.exec(src.slice(i, i + 4));
    if (pm && (pm[1] === "" || /^(r|b|u|f|rb|br|fr|rf)$/i.test(pm[1]))) {
      const start = i;
      const prefix = pm[1].toLowerCase();
      const q = pm[2];
      i += pm[1].length;
      const triple = src.startsWith(q.repeat(3), i);
      const delim = triple ? q.repeat(3) : q;
      i += delim.length;
      let val = "";
      while (i < n) {
        if (src.startsWith(delim, i)) {
          i += delim.length;
          break;
        }
        const c = src[i];
        if (!triple && c === "\n") break;
        if (c === "\\" && !prefix.includes("r")) {
          const nx = src[i + 1];
          val += nx === "n" ? "\n" : nx === "t" ? "	" : nx === "\n" ? "" : nx ?? "";
          i += 2;
          continue;
        }
        val += c;
        i++;
      }
      out.push({ t: "str", v: prefix.includes("f") ? null : val, at: start, end: i });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const s2 = i;
      while (i < n && /\w/.test(src[i])) i++;
      out.push({ t: "name", v: src.slice(s2, i), at: s2 });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const s2 = i;
      while (i < n && /[\w.]/.test(src[i])) i++;
      out.push({ t: "num", v: src.slice(s2, i), at: s2 });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["**", "==", "!=", "<=", ">=", ":=", "->"].includes(two)) {
      out.push({ t: "op", v: two, at: i });
      i += 2;
      continue;
    }
    out.push({ t: "op", v: ch, at: i });
    i++;
  }
  return out;
}
var nameOf = (t) => t?.t === "name" ? t.v : void 0;
function pyImports(toks) {
  const m = /* @__PURE__ */ new Map();
  const dotted = (k) => {
    let s2 = "";
    while (toks[k]?.t === "op" && toks[k].v === ".") {
      s2 += ".";
      k++;
    }
    if (toks[k]?.t !== "name") return [s2, k];
    s2 += toks[k++].v;
    while (toks[k]?.t === "op" && toks[k].v === "." && toks[k + 1]?.t === "name") {
      s2 += `.${toks[k + 1].v}`;
      k += 2;
    }
    return [s2, k];
  };
  const fromImport = /* @__PURE__ */ new Set();
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t !== "name") continue;
    if (t.v === "import" && !fromImport.has(k)) {
      let j = k + 1;
      for (; ; ) {
        const [mod, after] = dotted(j);
        if (!mod) break;
        j = after;
        let local = mod.split(".")[0];
        const alias = nameOf(toks[j]) === "as" ? nameOf(toks[j + 1]) : void 0;
        if (alias) {
          local = alias;
          m.set(local, mod);
          j += 2;
        } else m.set(local, local);
        if (toks[j]?.t === "op" && toks[j].v === ",") {
          j++;
          continue;
        }
        break;
      }
    } else if (t.v === "from") {
      const [mod, after] = dotted(k + 1);
      if (!mod || toks[after]?.v !== "import") continue;
      fromImport.add(after);
      let j = after + 1;
      if (toks[j]?.v === "(") j++;
      for (let name = nameOf(toks[j]); name !== void 0; name = nameOf(toks[j])) {
        let local = name;
        j++;
        const alias = nameOf(toks[j]) === "as" ? nameOf(toks[j + 1]) : void 0;
        if (alias) {
          local = alias;
          j += 2;
        }
        m.set(local, `${mod}.${name}`);
        if (toks[j]?.v === ",") {
          j++;
          continue;
        }
        break;
      }
    }
  }
  return m;
}
var HF_MODULES = ["transformers", "datasets", "huggingface_hub", "diffusers", "peft", "sentence_transformers"];
var isHfOrigin = (origin) => !!origin && HF_MODULES.includes(origin.split(".")[0]);
function pyArgs(toks, open) {
  const args = [];
  let depth = 0;
  let cur = [];
  let k = open + 1;
  const flush = () => {
    if (!cur.length) return;
    if (cur[0].t === "op" && (cur[0].v === "*" || cur[0].v === "**")) args.push({ star: cur[0].v, toks: cur.slice(1) });
    else if (cur[0].t === "name" && cur[1]?.t === "op" && cur[1].v === "=") args.push({ kw: cur[0].v, toks: cur.slice(2) });
    else args.push({ toks: cur });
    cur = [];
  };
  for (; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "op" && "([{".includes(t.v)) depth++;
    if (t.t === "op" && ")]}".includes(t.v)) {
      if (depth === 0) {
        flush();
        return { args, close: k };
      }
      depth--;
    }
    if (depth === 0 && t.t === "op" && t.v === ",") {
      flush();
      continue;
    }
    cur.push(t);
  }
  flush();
  return { args, close: toks.length - 1 };
}
function literal(a) {
  if (!a || !a.toks.length || !a.toks.every((t) => t.t === "str")) return void 0;
  const parts = a.toks.map((t) => t.v);
  return parts.some((p) => p == null) ? void 0 : parts.join("");
}
var isTrue = (a) => !!a && a.toks.length === 1 && a.toks[0].t === "name" && a.toks[0].v === "True";
var CALLS = {
  from_pretrained: { repoKw: ["pretrained_model_name_or_path", "repo_id"], repoPos: 0, repoType: "model" },
  load_dataset: { repoKw: ["path"], repoPos: 0, repoType: "dataset" },
  hf_hub_download: { repoKw: ["repo_id"], repoPos: 0, repoType: "model" },
  snapshot_download: { repoKw: ["repo_id"], repoPos: 0, repoType: "model" },
  pipeline: { repoKw: ["model"], repoPos: 1, repoType: "model" },
  // sentence-transformers downloads from the Hub too, and is how most embedding
  // models with remote code are loaded (167 of 353 public files sampled on
  // 2026-11-17 that name one of the cross-repository models).
  SentenceTransformer: { repoKw: ["model_name_or_path"], repoPos: 0, repoType: "model" },
  CrossEncoder: { repoKw: ["model_name_or_path", "model_name"], repoPos: 0, repoType: "model" },
  SparseEncoder: { repoKw: ["model_name_or_path"], repoPos: 0, repoType: "model" }
};
var lineAt = (starts, off) => {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (starts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
};
var lineStarts = (src) => {
  const s2 = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") s2.push(i + 1);
  return s2;
};
var NOSEC = /#\s*nosec\b(?!\s*:?\s*[A-Z]\d)|#\s*nosec\b[^\n]*\bB615\b/;
function pyStringConstants(toks) {
  const seen = /* @__PURE__ */ new Map();
  let depth = 0;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "op" && "([{".includes(t.v)) depth++;
    else if (t.t === "op" && ")]}".includes(t.v)) depth = Math.max(0, depth - 1);
    if (depth || t.t !== "name" || toks[k + 1]?.t !== "op" || toks[k + 1].v !== "=") continue;
    if (k > 0 && toks[k - 1].t === "op" && toks[k - 1].v === ".") continue;
    const v = toks[k + 2];
    const after = toks[k + 3];
    const single = v?.t === "str" && v.v != null && !(after?.t === "str") && !(after?.t === "op" && [".", "+", "[", "(", "%"].includes(after.v));
    const value = single ? v.v : null;
    if (!seen.has(t.v)) seen.set(t.v, value);
    else if (seen.get(t.v) !== value) seen.set(t.v, null);
  }
  const out = /* @__PURE__ */ new Map();
  for (const [k, v] of seen) if (v != null) out.set(k, v);
  return out;
}
function envFallback(toks, k) {
  let j = k;
  if (nameOf(toks[j]) === "os" && toks[j + 1]?.t === "op" && toks[j + 1].v === ".") j += 2;
  if (nameOf(toks[j]) === "environ" && toks[j + 1]?.t === "op" && toks[j + 1].v === "." && nameOf(toks[j + 2]) === "get") j += 2;
  else if (nameOf(toks[j]) !== "getenv") return void 0;
  if (toks[j + 1]?.t !== "op" || toks[j + 1].v !== "(") return void 0;
  const { args, close } = pyArgs(toks, j + 1);
  const fb = args.length === 2 && !args[1].kw ? literal(args[1]) : literal(args.find((a) => a.kw === "default"));
  return fb === void 0 ? void 0 : { value: fb, close };
}
function pyIdSources(toks, starts, consts) {
  const lineOfTok = (k) => lineAt(starts, toks[k].at);
  const colOfTok = (k) => toks[k].at - starts[lineOfTok(k) - 1];
  const scopes = [];
  for (let k = 0; k + 2 < toks.length; k++) {
    if (nameOf(toks[k]) !== "def" || toks[k + 1].t !== "name" || toks[k + 2].t !== "op" || toks[k + 2].v !== "(") continue;
    const { args, close } = pyArgs(toks, k + 2);
    const params = /* @__PURE__ */ new Map();
    for (const a of args) {
      if (a.star) continue;
      const name = a.kw ?? nameOf(a.toks[0]);
      if (!name) continue;
      let value = a.kw ? a : void 0;
      if (!a.kw) {
        let depth3 = 0;
        let eq = -1;
        a.toks.forEach((t, i) => {
          if (t.t !== "op") return;
          if ("([{".includes(t.v)) depth3++;
          else if (")]}".includes(t.v)) depth3--;
          else if (t.v === "=" && depth3 === 0) eq = i;
        });
        if (eq > 0) value = { toks: a.toks.slice(eq + 1) };
      }
      params.set(name, literal(value) ?? null);
    }
    const col = colOfTok(k);
    let to = toks.length;
    let depth2 = 0;
    for (let j = close + 1; j < toks.length; j++) {
      const t = toks[j];
      if (t.t === "op" && "([{".includes(t.v)) depth2++;
      else if (t.t === "op" && ")]}".includes(t.v)) depth2 = Math.max(0, depth2 - 1);
      else if (depth2 === 0 && lineOfTok(j) !== lineOfTok(j - 1) && lineOfTok(j) > lineOfTok(close) && colOfTok(j) <= col) {
        to = j;
        break;
      }
    }
    scopes.push({ from: close, to, params });
  }
  const paramDefault = (name, at2) => {
    let best;
    for (const s2 of scopes) if (at2 > s2.from && at2 < s2.to && s2.params.has(name) && (!best || s2.from > best.from)) best = s2;
    return best?.params.get(name) ?? void 0;
  };
  const argDefaults = /* @__PURE__ */ new Map();
  const setArg = (dest, v) => argDefaults.set(dest, argDefaults.has(dest) && argDefaults.get(dest) !== v ? null : v);
  for (let k = 1; k + 1 < toks.length; k++) {
    const n = nameOf(toks[k]);
    if (n !== "add_argument" && n !== "set_defaults" || toks[k - 1].t !== "op" || toks[k - 1].v !== "." || toks[k + 1].t !== "op" || toks[k + 1].v !== "(") continue;
    const { args } = pyArgs(toks, k + 1);
    if (n === "set_defaults") {
      for (const a of args) {
        const v = a.kw ? literal(a) : void 0;
        if (a.kw && v !== void 0) setArg(a.kw, v);
      }
      continue;
    }
    const dflt = literal(args.find((a) => a.kw === "default"));
    if (dflt === void 0) continue;
    const flags = args.filter((a) => !a.kw && !a.star).map((a) => literal(a)).filter((x) => x !== void 0);
    const dest = literal(args.find((a) => a.kw === "dest")) ?? (flags.find((f) => f.startsWith("--")) ?? flags.find((f) => !f.startsWith("-")))?.replace(/^--/, "").replace(/-/g, "_");
    if (dest) setArg(dest, dflt);
  }
  const envConsts = /* @__PURE__ */ new Map();
  const attrs = /* @__PURE__ */ new Map();
  let depth = 0;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "op" && "([{".includes(t.v)) depth++;
    else if (t.t === "op" && ")]}".includes(t.v)) depth = Math.max(0, depth - 1);
    if (depth || t.t !== "name") continue;
    const eqAt = toks[k + 1]?.t === "op" && toks[k + 1].v === "=" ? k + 1 : -1;
    if (eqAt < 0) continue;
    const isAttr = k >= 2 && toks[k - 1].t === "op" && toks[k - 1].v === "." && (nameOf(toks[k - 2]) === "self" || nameOf(toks[k - 2]) === "cls") && !(toks[k - 3]?.t === "op" && toks[k - 3].v === ".");
    if (k > 0 && toks[k - 1].t === "op" && toks[k - 1].v === "." && !isAttr) continue;
    const v = toks[eqAt + 1];
    if (!v) continue;
    const env = envFallback(toks, eqAt + 1);
    const endsAt = env ? env.close : eqAt + 1;
    const after = toks[endsAt + 1];
    const alone = !after || lineOfTok(endsAt + 1) !== lineOfTok(endsAt);
    let r = null;
    if (alone && env) r = { value: env.value, via: "default" };
    else if (alone && v.t === "str" && v.v != null) r = { value: v.v, via: "variable" };
    else if (alone && v.t === "name" && isAttr) {
      const d = paramDefault(v.v, k);
      const c = d === void 0 ? consts.get(v.v) : void 0;
      r = d !== void 0 ? { value: d, via: "default" } : c !== void 0 ? { value: c, via: "variable" } : null;
    }
    if (isAttr) attrs.set(t.v, attrs.has(t.v) && attrs.get(t.v)?.value !== r?.value ? null : r);
    else if (env) envConsts.set(t.v, envConsts.has(t.v) && envConsts.get(t.v) !== (alone ? env.value : null) ? null : alone ? env.value : null);
  }
  return (a, at2) => {
    if (!a || !a.toks.length) return void 0;
    const ts = a.toks;
    const isOp = (t, v) => t?.t === "op" && t.v === v;
    if (ts.length === 1 && ts[0].t === "name") {
      const d = paramDefault(ts[0].v, at2);
      if (d !== void 0) return { value: d, via: "default" };
      const e = envConsts.get(ts[0].v);
      if (e != null && !consts.has(ts[0].v)) return { value: e, via: "default" };
      const c = consts.get(ts[0].v);
      return c === void 0 ? void 0 : { value: c, via: "variable" };
    }
    if (ts.length === 3 && ts[0].t === "name" && isOp(ts[1], ".") && ts[2].t === "name") {
      if (ts[0].v === "self" || ts[0].v === "cls") {
        const r = attrs.get(ts[2].v);
        if (r) return r;
        const c = attrs.has(ts[2].v) ? void 0 : consts.get(ts[2].v);
        return c === void 0 ? void 0 : { value: c, via: "variable" };
      }
      const d = argDefaults.get(ts[2].v);
      return d == null ? void 0 : { value: d, via: "default" };
    }
    const last = ts[ts.length - 1];
    if (last.t === "str" && last.v != null && (ts.length === 3 && ts[0].t === "name" && nameOf(ts[1]) === "or" || ts.length === 5 && ts[0].t === "name" && nameOf(ts[1]) === "if" && nameOf(ts[3]) === "else")) return { value: last.v, via: "default" };
    const env = envFallback(ts, 0);
    if (env && env.close === ts.length - 1) return { value: env.value, via: "default" };
    return void 0;
  };
}
var WRAPPER_CALLS = {
  HuggingFaceEmbedding: { repoKw: ["model_name"], repoPos: 0 },
  // llama_index
  HuggingFaceEmbeddings: { repoKw: ["model_name"], repoPos: -1 },
  // langchain: keyword only
  HuggingFaceBgeEmbeddings: { repoKw: ["model_name"], repoPos: -1 }
};
var WRAPPER_MODULES = ["llama_index", "langchain", "langchain_huggingface", "langchain_community"];
var isWrapperOrigin = (origin) => !!origin && WRAPPER_MODULES.includes(origin.split(".")[0]);
var VLLM_CALLS = {
  LLM: { repoKw: ["model"], repoPos: 0 },
  EngineArgs: { repoKw: ["model"], repoPos: -1 },
  AsyncEngineArgs: { repoKw: ["model"], repoPos: -1 }
};
var isVllmOrigin = (origin) => !!origin && origin.split(".")[0] === "vllm";
var RECORD_NAME_KWS = ["name", "model", "model_name", "model_id", "repo_id", "hf_model_id", "model_name_or_path"];
function scanPython(src, path, lineOf = (l) => l) {
  const toks = pyTokens(src);
  const imports = pyImports(toks);
  const hfImported = [...imports.values()].some(isHfOrigin) || KEEP_PINNED && [...imports.values()].some((o) => isWrapperOrigin(o) || isVllmOrigin(o));
  if (!hfImported && !KEEP_PINNED) return [];
  const starts = lineStarts(src);
  const lines = src.split("\n");
  const hits = [];
  const consts = KEEP_PINNED ? pyStringConstants(toks) : /* @__PURE__ */ new Map();
  const named = (a) => a && a.toks.length === 1 && a.toks[0].t === "name" ? consts.get(a.toks[0].v) : void 0;
  const idSource = KEEP_PINNED ? pyIdSources(toks, starts, consts) : void 0;
  const callSpan = (k, close) => [lineAt(starts, toks[k].at), lineAt(starts, toks[close]?.at ?? toks[k].at)];
  if (KEEP_PINNED) {
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (t.t !== "name" || CALLS[t.v] || toks[k + 1]?.t !== "op" || toks[k + 1].v !== "(") continue;
      if (k > 0 && toks[k - 1].t === "name" && toks[k - 1].v === "def") continue;
      const { args, close } = pyArgs(toks, k + 1);
      const kw = (name) => args.find((a) => a.kw === name);
      const revArg = kw("revision");
      const rev = literal(revArg) ?? named(revArg);
      if (!rev || !isPinnedRevision(rev)) continue;
      const nameArg = RECORD_NAME_KWS.map(kw).find(Boolean);
      const repo = literal(nameArg) ?? named(nameArg);
      if (!repo || !repo.includes("/") || looksLocal(repo) || !HUB_ID.test(repo)) continue;
      const [first, last] = callSpan(k, close);
      if (lines.slice(first - 1, last).some((l) => NOSEC.test(l))) continue;
      hits.push({ rule: "pin/hf-floating-revision", path, line: lineOf(first), api: t.v, repo, repoType: "model", revision: rev, syntax: "python", pinned: true, via: "record", ...lines.slice(first - 1, last).some((l) => /code_revision/.test(l)) ? { codeRevision: true } : {} });
    }
  }
  if (KEEP_PINNED) {
    for (let k = 0; k < toks.length; k++) {
      if (toks[k].t !== "op" || toks[k].v !== "{") continue;
      let depth = 1;
      let owner;
      let nest = 0;
      for (let b = k - 1; b >= 0 && b >= k - 20; b--) {
        const x = toks[b];
        if (x.t === "op" && (x.v === "]" || x.v === ")")) {
          nest++;
          continue;
        }
        if (x.t === "op" && (x.v === "[" || x.v === "(")) {
          if (nest > 0) {
            nest--;
            continue;
          }
          break;
        }
        if (nest > 0) continue;
        if (x.t === "op" && (x.v === "," || x.v === "{")) break;
        if (x.t === "name" && toks[b + 1]?.t === "op" && (toks[b + 1].v === "=" || toks[b + 1].v === ":") && (b === 0 || lineAt(starts, toks[b - 1].at) !== lineAt(starts, x.at))) {
          owner = x.v;
          break;
        }
      }
      for (let j = k + 1; j < toks.length && depth > 0; j++) {
        const x = toks[j];
        if (x.t === "op" && (x.v === "{" || x.v === "[" || x.v === "(")) {
          depth++;
          continue;
        }
        if (x.t === "op" && (x.v === "}" || x.v === "]" || x.v === ")")) {
          depth--;
          continue;
        }
        if (depth !== 1 || x.t !== "str" || x.v == null) continue;
        const colon = toks[j + 1];
        const val = toks[j + 2];
        const after = toks[j + 3];
        if (colon?.t !== "op" || colon.v !== ":" || val?.t !== "str" || val.v == null) continue;
        if (after && !(after.t === "op" && (after.v === "," || after.v === "}"))) continue;
        if (!/^[0-9a-f]{40}$/.test(val.v) || !x.v.includes("/") || looksLocal(x.v) || !HUB_ID.test(x.v)) continue;
        const ln = lineAt(starts, x.at);
        if (NOSEC.test(lines[ln - 1] ?? "")) continue;
        hits.push({ rule: "pin/hf-floating-revision", path, line: lineOf(ln), api: owner ?? "pin table", repo: x.v, repoType: "model", revision: val.v, syntax: "python", pinned: true, via: "record" });
      }
    }
  }
  if (!hfImported) return hits;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t !== "name") continue;
    const wrapper = KEEP_PINNED && !CALLS[t.v] ? WRAPPER_CALLS[t.v] : void 0;
    const engineCall = KEEP_PINNED && !CALLS[t.v] && !wrapper ? VLLM_CALLS[t.v] : void 0;
    if (!CALLS[t.v] && !wrapper && !engineCall || toks[k + 1]?.t !== "op" || toks[k + 1].v !== "(") continue;
    if (k > 0 && toks[k - 1].t === "name" && toks[k - 1].v === "def") continue;
    const spec = wrapper ? { ...wrapper, repoType: "model" } : engineCall ? { ...engineCall, repoType: "model" } : CALLS[t.v];
    const chain = [t.v];
    let r = k - 1;
    while (r >= 1 && toks[r].t === "op" && toks[r].v === "." && nameOf(toks[r - 1]) !== void 0) {
      chain.unshift(nameOf(toks[r - 1]));
      r -= 2;
    }
    if (r >= 0 && toks[r].t === "op" && toks[r].v === ".") continue;
    const root = chain[0];
    const origin = imports.get(root);
    const resolvesHf = wrapper ? isWrapperOrigin(origin) : engineCall ? isVllmOrigin(origin) : isHfOrigin(origin);
    if (engineCall && !resolvesHf) continue;
    if (chain.length === 1 && !resolvesHf) continue;
    if (t.v === "pipeline" && !(origin ?? "").startsWith("transformers")) continue;
    const { args, close } = pyArgs(toks, k + 1);
    const firstLine = lineAt(starts, toks[k - (chain.length - 1) * 2].at);
    const lastLine = lineAt(starts, toks[close]?.at ?? t.at);
    if (lines.slice(firstLine - 1, lastLine).some((l) => NOSEC.test(l))) continue;
    const kw = (name) => args.find((a) => a.kw === name);
    if (args.some((a) => a.star === "**")) continue;
    if (isTrue(kw("local_files_only"))) continue;
    let revArg = kw("revision") ?? kw("commit_id");
    if (wrapper && !revArg) {
      const mk = kw("model_kwargs");
      const at2 = mk ? mk.toks.findIndex((x, i) => x.t === "str" && x.v === "revision" && mk.toks[i + 1]?.t === "op" && mk.toks[i + 1].v === ":") : -1;
      if (mk && at2 >= 0) revArg = { toks: [mk.toks[at2 + 2]].filter(Boolean) };
      else if (mk && !(mk.toks[0]?.t === "op" && mk.toks[0].v === "{") && /['"]revision['"]/.test(src)) continue;
    }
    let revision;
    let via;
    if (revArg) {
      let v = literal(revArg);
      if (v === void 0 && (v = named(revArg)) !== void 0) via = "variable";
      if (v === void 0) continue;
      if (isPinnedRevision(v) && !KEEP_PINNED) continue;
      revision = v;
    }
    const pinned = revision !== void 0 && isPinnedRevision(revision);
    const positional = args.filter((a) => !a.kw && !a.star);
    const peft = t.v === "from_pretrained" && /^PeftModel/.test(chain[chain.length - 2] ?? "");
    const repoArg = (peft ? kw("model_id") : spec.repoKw.map(kw).find(Boolean)) ?? positional[peft ? 1 : spec.repoPos];
    if (!repoArg) continue;
    let repo = literal(repoArg);
    if (repo === void 0) {
      const r2 = idSource ? idSource(repoArg, k) : void 0;
      if (r2) {
        repo = r2.value;
        via = r2.via;
      }
    }
    const api = chain.join(".");
    let trust;
    if (KEEP_PINNED && t.v !== "hf_hub_download" && t.v !== "snapshot_download") {
      const tk = kw("trust_remote_code");
      const mk = wrapper ? kw("model_kwargs") : void 0;
      if (tk) trust = !(tk.toks.length === 1 && tk.toks[0].t === "name" && tk.toks[0].v === "False");
      else if (mk) trust = mk.toks[0]?.t === "op" && mk.toks[0].v === "{" ? mk.toks.some((x) => x.t === "str" && x.v === "trust_remote_code") : void 0;
      else trust = false;
    }
    const repoType = spec.repoType === "dataset" || kw("repo_type") && literal(kw("repo_type")) === "dataset" ? "dataset" : "model";
    const line = lineOf(firstLine);
    if (repo === void 0) {
      if (!resolvesHf) continue;
      if (localExpr(repoArg)) continue;
      if (pinned) continue;
      hits.push({ rule: revision ? "pin/hf-floating-revision" : "pin/hf-unpinned-dynamic", path, line, api, repoType, revision, syntax: "python" });
      continue;
    }
    if (looksLocal(repo) || !HUB_ID.test(repo)) continue;
    if (t.v === "load_dataset" && BUILDERS.has(repo)) continue;
    hits.push({ rule: revision ? "pin/hf-floating-revision" : "pin/hf-unpinned", path, line, api, repo, repoType, revision, syntax: "python", ...pinned ? { pinned } : {}, ...via ? { via } : {}, ...wrapper ? { wrapper: true } : {}, ...KEEP_PINNED && peft ? { adapter: true } : {}, ...trust !== void 0 ? { trustRemoteCode: trust } : {}, ...KEEP_PINNED && (kw("code_revision") || lines.slice(firstLine - 1, lastLine).some((l) => /code_revision/.test(l))) ? { codeRevision: true } : {} });
  }
  return hits;
}
function localExpr(a) {
  const names = a.toks.filter((t) => t.t === "name").map((t) => t.v);
  if (a.toks.some((t) => t.t === "op" && t.v === "/")) return true;
  if (names[0] === "os" && names[1] === "path") return true;
  if (["Path", "PurePath", "join", "str"].includes(names[0]) && a.toks[1]?.t === "op" && a.toks[1].v === "(") return true;
  const simple = a.toks.every((t) => t.t === "name" || t.t === "op" && t.v === ".");
  const last = names[names.length - 1] ?? "";
  return simple && /(^|_)(dir|directory|folder|output_path|save_path|local_path|checkpoint_path|ckpt_path|checkpoint_dir)s?$/i.test(last);
}
var BUILDERS = /* @__PURE__ */ new Set(["json", "csv", "parquet", "text", "arrow", "imagefolder", "audiofolder", "videofolder", "webdataset", "pandas", "sql", "xml", "generator"]);
function pyScalars(toks, starts) {
  const seen = /* @__PURE__ */ new Map();
  let depth = 0;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "op" && "([{".includes(t.v)) depth++;
    else if (t.t === "op" && ")]}".includes(t.v)) depth = Math.max(0, depth - 1);
    if (depth || t.t !== "name" || toks[k + 1]?.t !== "op" || toks[k + 1].v !== "=") continue;
    if (k > 0 && toks[k - 1].t === "op" && toks[k - 1].v === ".") continue;
    let j = k + 2;
    const neg = toks[j]?.t === "op" && toks[j].v === "-";
    if (neg) j++;
    const v = toks[j];
    const after = toks[j + 1];
    const alone = !!v && (!after || lineAt(starts, after.at) !== lineAt(starts, v.at));
    let value;
    if (alone && v.t === "str" && v.v != null && !neg) value = v.v;
    else if (alone && v.t === "num") {
      const n = Number(v.v.replace(/_/g, ""));
      value = Number.isFinite(n) ? neg ? -n : n : void 0;
    } else if (alone && v.t === "name" && !neg && ["True", "False", "None"].includes(v.v)) value = v.v === "True" ? true : v.v === "False" ? false : null;
    if (!seen.has(t.v)) seen.set(t.v, value);
    else if (JSON.stringify(seen.get(t.v)) !== JSON.stringify(value)) seen.set(t.v, void 0);
  }
  const out = /* @__PURE__ */ new Map();
  for (const [k, v] of seen) if (v !== void 0) out.set(k, v);
  return out;
}
function pyValue(toks, scalars) {
  let i = 0;
  const op = (v2) => toks[i]?.t === "op" && toks[i].v === v2;
  const parse2 = () => {
    const t = toks[i];
    if (!t) return void 0;
    if (t.t === "str") {
      let s2 = "";
      while (toks[i]?.t === "str") {
        const x = toks[i];
        if (x.v == null) return void 0;
        s2 += x.v;
        i++;
      }
      return s2;
    }
    if (t.t === "num") {
      i++;
      const n = Number(t.v.replace(/_/g, ""));
      return Number.isFinite(n) ? n : void 0;
    }
    if (op("-") && toks[i + 1]?.t === "num") {
      i += 2;
      const n = Number(toks[i - 1].v.replace(/_/g, ""));
      return Number.isFinite(n) ? -n : void 0;
    }
    if (t.t === "name") {
      i++;
      if (t.v === "True") return true;
      if (t.v === "False") return false;
      if (t.v === "None") return null;
      return scalars.has(t.v) ? scalars.get(t.v) : void 0;
    }
    if (op("[") || op("(")) {
      const close = op("[") ? "]" : ")";
      i++;
      const out = [];
      while (!op(close)) {
        const v2 = parse2();
        if (v2 === void 0) return void 0;
        out.push(v2);
        if (op(",")) i++;
        else if (!op(close)) return void 0;
      }
      i++;
      return out;
    }
    if (op("{")) {
      i++;
      const out = {};
      while (!op("}")) {
        const k = parse2();
        if (typeof k !== "string" || !op(":")) return void 0;
        i++;
        const v2 = parse2();
        if (v2 === void 0) return void 0;
        out[k] = v2;
        if (op(",")) i++;
        else if (!op("}")) return void 0;
      }
      i++;
      return out;
    }
    return void 0;
  };
  const v = parse2();
  return i === toks.length ? v : void 0;
}
function pythonLaunchesIn(src) {
  const toks = pyTokens(src);
  const imports = pyImports(toks);
  if (![...imports.values()].some(isVllmOrigin)) return [];
  const starts = lineStarts(src);
  const scalars = pyScalars(toks, starts);
  const envAt = [];
  for (let k = 0; k + 4 < toks.length; k++) {
    if (nameOf(toks[k]) !== "environ") continue;
    const a = toks[k + 1];
    const key = toks[k + 2];
    if (a?.t === "op" && a.v === "[" && key?.t === "str" && key.v && toks[k + 3]?.t === "op" && toks[k + 3].v === "]" && toks[k + 4]?.t === "op" && toks[k + 4].v === "=") {
      const v = pyValue([toks[k + 5]].filter(Boolean), scalars);
      if (typeof v === "string" || typeof v === "number") envAt.push({ at: toks[k].at, key: key.v, value: String(v) });
    } else if (a?.t === "op" && a.v === "." && nameOf(toks[k + 2]) === "setdefault" && toks[k + 3]?.t === "op" && toks[k + 3].v === "(") {
      const { args } = pyArgs(toks, k + 3);
      const kk = args[0] ? pyValue(args[0].toks, scalars) : void 0;
      const vv = args[1] ? pyValue(args[1].toks, scalars) : void 0;
      if (typeof kk === "string" && (typeof vv === "string" || typeof vv === "number")) envAt.push({ at: toks[k].at, key: kk, value: String(vv) });
    }
  }
  const out = [];
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t !== "name" || !VLLM_CALLS[t.v] || toks[k + 1]?.t !== "op" || toks[k + 1].v !== "(") continue;
    if (k > 0 && nameOf(toks[k - 1]) === "def") continue;
    if (k > 0 && nameOf(toks[k - 1]) === "class") continue;
    const chain = [t.v];
    let r = k - 1;
    while (r >= 1 && toks[r].t === "op" && toks[r].v === "." && nameOf(toks[r - 1]) !== void 0) {
      chain.unshift(nameOf(toks[r - 1]));
      r -= 2;
    }
    if (r >= 0 && toks[r].t === "op" && toks[r].v === ".") continue;
    if (!isVllmOrigin(imports.get(chain[0]))) continue;
    const { args } = pyArgs(toks, k + 1);
    const spec = VLLM_CALLS[t.v];
    const positional = args.filter((a) => !a.kw && !a.star);
    const modelArg = args.find((a) => a.kw === "model") ?? (spec.repoPos >= 0 ? positional[spec.repoPos] : void 0);
    const model = modelArg ? pyValue(modelArg.toks, scalars) : void 0;
    if (typeof model !== "string" || looksLocal(model) || !/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(model)) continue;
    const words = ["vllm", "serve", model];
    const unresolved = [];
    let revision;
    for (const a of args) {
      if (a.star) {
        unresolved.push(`${a.star}${a.toks.map((x) => "v" in x ? x.v : "").join("")}`);
        continue;
      }
      if (!a.kw || a.kw === "model") continue;
      const v = pyValue(a.toks, scalars);
      if (v === void 0) {
        unresolved.push(a.kw);
        continue;
      }
      const flag = `--${a.kw.replace(/_/g, "-")}`;
      if (v === null) continue;
      if (v === true) words.push(flag);
      else if (v === false) words.push(`--no-${a.kw.replace(/_/g, "-")}`);
      else if (typeof v === "object") words.push(flag, JSON.stringify(v));
      else words.push(flag, String(v));
      if (a.kw === "revision" && typeof v === "string") revision = v;
    }
    const env = {};
    for (const e of envAt) if (e.at < t.at) env[e.key] = e.value;
    out.push({ line: lineAt(starts, t.at), words, modelId: model, ...revision ? { revision } : {}, env, unresolved });
  }
  return out;
}
function shellCommands(s2) {
  const exec = /^\s*(?:CMD|ENTRYPOINT|RUN)\s*(\[.*\])\s*$/.exec(s2);
  if (exec) {
    try {
      const arr = JSON.parse(exec[1]);
      if (Array.isArray(arr) && arr.every((x) => typeof x === "string")) return [arr];
    } catch {
    }
  }
  const flow = yamlExecArray(s2);
  if (flow) return [flow];
  const cmds = [];
  let cur = [];
  let word2 = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) cur.push(word2);
    word2 = "";
    inWord = false;
  };
  const endCmd = () => {
    endWord();
    if (cur.length) cmds.push(cur);
    cur = [];
  };
  for (let i = 0; i < s2.length; i++) {
    const c = s2[i];
    if (c === '"' || c === "'") {
      const j = s2.indexOf(c, i + 1);
      const end = j < 0 ? s2.length : j;
      word2 += s2.slice(i + 1, end);
      inWord = true;
      i = end;
      continue;
    }
    if (c === "\\" && i + 1 < s2.length) {
      word2 += s2[++i];
      inWord = true;
      continue;
    }
    if (/\s/.test(c)) {
      endWord();
      continue;
    }
    if (";&|()".includes(c)) {
      endCmd();
      continue;
    }
    word2 += c;
    inWord = true;
  }
  endCmd();
  const nested = [];
  for (const cmd of cmds) {
    const k = cmd.indexOf("-c");
    if (k > 0 && /(^|\/)(ba|z)?sh$/.test(cmd[k - 1]) && cmd[k + 1]) nested.push(...shellCommands(cmd[k + 1]));
  }
  return [...cmds, ...nested];
}
function yamlExecArray(s2) {
  const m = /^\s*(?:-\s+)?[A-Za-z_][\w.-]*\s*:\s*(\[.*\])\s*$/.exec(s2);
  if (!m) return null;
  try {
    const a = JSON.parse(m[1]);
    return Array.isArray(a) && a.length > 0 && a.every((x) => typeof x === "string") ? a : null;
  } catch {
    return null;
  }
}
function ollamaHubRef(s2) {
  const m = /^(?:https?:\/\/)?(?:hf\.co|huggingface\.co)\/([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)(?::([\w.-]+))?$/.exec(s2);
  return m ? { repo: m[1], ...m[2] ? { tag: m[2] } : {} } : null;
}
function ollamaPullOf(words) {
  for (let i = 0; i + 2 < words.length; i++) {
    if (!(words[i] === "ollama" || words[i].endsWith("/ollama")) || !/^(run|pull)$/.test(words[i + 1])) continue;
    const ref = ollamaHubRef(words[i + 2]);
    if (ref) return { verb: words[i + 1], ...ref };
  }
  return null;
}
var TRTLLM_OTHER_SUBCOMMANDS = /* @__PURE__ */ new Set(["disaggregated", "disaggregated_mpi_worker", "embeddings", "mm_embedding_serve", "rerank", "mooncake_master", "mooncake_pool_report"]);
function logicalLines(src) {
  const raw = src.split(/\r?\n/);
  const out = [];
  const clean = (l) => l.replace(/(^|\s)#.*$/, "");
  for (let i = 0; i < raw.length; i++) {
    if (/^\s*#/.test(raw[i])) continue;
    const start = i;
    let text2 = clean(raw[i]);
    let whole = raw[i];
    while (/\\\s*$/.test(text2) && i + 1 < raw.length) {
      i++;
      whole += `
${raw[i]}`;
      if (/^\s*#/.test(raw[i])) {
        text2 = text2.replace(/\\\s*$/, " \\");
        continue;
      }
      text2 = text2.replace(/\\\s*$/, " ") + clean(raw[i]);
    }
    out.push({ text: text2, raw: whole, line: start + 1 });
  }
  return out;
}
function flagValue(words, names) {
  for (let i = 0; i < words.length; i++) {
    for (const n of names) {
      if (words[i] === n) return { present: true, value: words[i + 1] };
      if (words[i].startsWith(`${n}=`)) return { present: true, value: words[i].slice(n.length + 1) };
    }
  }
  return { present: false };
}
function flagValues(words, name) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    if (words[i].startsWith(`${name}=`)) out.push(words[i].slice(name.length + 1));
    else if (words[i] === name) for (let j = i + 1; j < words.length && !words[j].startsWith("--"); j++) out.push(words[j]);
  }
  return out;
}
function launchOf(words) {
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const nx = words[i + 1];
    if ((w === "vllm" || w.endsWith("/vllm")) && nx === "serve") {
      const rest = words.slice(i + 2);
      const pos = rest[0] && !rest[0].startsWith("-") ? rest[0] : void 0;
      return { api: "vllm serve", model: pos ?? flagValue(rest, ["--model"]).value, rest, repoType: "model" };
    }
    if (w === "-m" && nx && /^(vllm\.entrypoints\.(openai\.)?api_server|sglang\.launch_server)$/.test(nx)) {
      const rest = words.slice(i + 2);
      return { api: `python -m ${nx}`, model: flagValue(rest, ["--model", "--model-path"]).value, rest, repoType: "model" };
    }
    if (w === "trtllm-serve" || w.endsWith("/trtllm-serve")) {
      let rest = words.slice(i + 1);
      if (rest[0] === "serve") rest = rest.slice(1);
      else if (rest[0] && TRTLLM_OTHER_SUBCOMMANDS.has(rest[0])) return null;
      const pos = rest[0] && !rest[0].startsWith("-") ? rest[0] : void 0;
      return { api: "trtllm-serve", model: pos, rest, repoType: "model", revFlags: ["--hf_revision", "--revision"] };
    }
    if ((w === "huggingface-cli" || w === "hf") && nx === "download") {
      const rest = words.slice(i + 2);
      const pos = rest.find((x, j) => !x.startsWith("-") && !(j > 0 && /^--(repo-type|revision|local-dir|cache-dir|include|exclude|token)$/.test(rest[j - 1])));
      const rt = flagValue(rest, ["--repo-type"]).value;
      return { api: `${w} download`, model: pos, rest, repoType: rt === "dataset" ? "dataset" : "model" };
    }
  }
  return null;
}
function scanShell(src, path, lineOf = (l) => l) {
  const hits = [];
  const lls = logicalLines(src);
  for (let k = 0; k < lls.length; k++) {
    const ll = lls[k];
    if (/#\s*nosec\b/.test(ll.raw)) continue;
    const flow = yamlExecArray(ll.text);
    const args = flow && /^\s*-?\s*args\s*:/.test(lls[k + 1]?.text ?? "") ? yamlExecArray(lls[k + 1].text) : null;
    for (const words of flow && args ? [[...flow, ...args]] : shellCommands(ll.text)) {
      const ol = ollamaPullOf(words);
      if (ol) {
        hits.push({ rule: "pin/hf-unpinned", path, line: lineOf(ll.line), api: `ollama ${ol.verb}`, repo: ol.repo, repoType: "model", syntax: "shell", pinHint: "ollama", trustRemoteCode: false });
        continue;
      }
      const L = launchOf(words);
      if (KEEP_PINNED && L && L.repoType === "model" && !L.api.endsWith("download")) {
        const served = L.model && !L.model.startsWith("$") && !looksLocal(L.model) && HUB_ID.test(L.model) ? L.model : void 0;
        for (const flag of ["--lora-modules", "--lora-paths"]) {
          for (const v of flagValues(L.rest, flag)) {
            let id = v.includes("=") ? v.slice(v.indexOf("=") + 1) : v;
            if (v.startsWith("{")) {
              try {
                id = String(JSON.parse(v).path ?? "");
              } catch {
                id = "";
              }
            }
            if (!id.includes("/") || looksLocal(id) || !HUB_ID.test(id)) continue;
            hits.push({ rule: "pin/hf-unpinned", path, line: lineOf(ll.line), api: `${L.api} ${flag}`, repo: id, repoType: "model", syntax: "shell", adapter: true, trustRemoteCode: false, ...served ? { servedBase: served } : {} });
          }
        }
      }
      if (!L || !L.model) continue;
      const rev = flagValue(L.rest, L.revFlags ?? ["--revision"]);
      const pinned = rev.present && rev.value !== void 0 && isPinnedRevision(rev.value);
      if (rev.present && (rev.value === void 0 || rev.value.startsWith("$") || pinned && !KEEP_PINNED)) continue;
      const line = lineOf(ll.line);
      const revision = rev.present ? rev.value : void 0;
      if (L.model.startsWith("$") || /[{}]/.test(L.model)) {
        if (pinned) continue;
        hits.push({ rule: revision ? "pin/hf-floating-revision" : "pin/hf-unpinned-dynamic", path, line, api: L.api, repoType: L.repoType, revision, syntax: "shell" });
        continue;
      }
      if (looksLocal(L.model) || !HUB_ID.test(L.model)) continue;
      hits.push({ rule: revision ? "pin/hf-floating-revision" : "pin/hf-unpinned", path, line, api: L.api, repo: L.model, repoType: L.repoType, revision, syntax: "shell", ...pinned ? { pinned } : {}, ...KEEP_PINNED && flagValue(L.rest, ["--code-revision"]).present ? { codeRevision: true } : {} });
    }
  }
  return hits;
}
function scanModelfile(src, path) {
  const hits = [];
  src.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*#/.test(l) || /#\s*nosec\b/.test(l)) return;
    const m = /^\s*FROM\s+(\S+)\s*$/i.exec(l);
    const ref = m ? ollamaHubRef(m[1]) : null;
    if (ref) hits.push({ rule: "pin/hf-unpinned", path, line: i + 1, api: "Modelfile FROM", repo: ref.repo, repoType: "model", syntax: "shell", pinHint: "ollama", trustRemoteCode: false });
  });
  return hits;
}
function scanNimModels(src, path, syntax) {
  const lines = src.split(/\r?\n/);
  const hits = [];
  const REPO = "([A-Za-z0-9][\\w.-]*\\/[A-Za-z0-9][\\w.-]*)";
  const inline = new RegExp(`\\b(NIM_MODEL_(?:NAME|PATH))["']?\\s*[=:]\\s*["']?hf:\\/\\/${REPO}`, "g");
  const push = (line, key, repo) => {
    if (looksLocal(repo) || !HUB_ID.test(repo)) return;
    hits.push({ rule: "pin/hf-unpinned", path, line, api: `env ${key}`, repo, repoType: "model", syntax, via: "env", pinHint: "nim" });
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*#/.test(l) || /#\s*nosec\b/.test(l) || /\{\{|\$\{/.test(l)) continue;
    for (const m of l.matchAll(inline)) push(i + 1, m[1], m[2]);
    const name = /^\s*-\s+name\s*:\s*["']?(NIM_MODEL_(?:NAME|PATH))["']?\s*$/.exec(l);
    const value = name ? new RegExp(`^\\s*value\\s*:\\s*["']?hf:\\/\\/${REPO}`).exec(lines[i + 1] ?? "") : null;
    if (name && value) push(i + 2, name[1], value[1]);
  }
  return hits;
}
var YAML_MODEL_KEYS = ["base_model", "model_name_or_path", "model_name", "model_id", "pretrained_model_name_or_path", "model"];
var YAML_CONFIG_KEYS = [...CONFIG_MODEL_KEYS].filter((k) => !YAML_MODEL_KEYS.includes(k));
var API_PREFIXES = /* @__PURE__ */ new Set(["openai", "anthropic", "azure", "azure_ai", "bedrock", "vertex_ai", "gemini", "groq", "together_ai", "ollama", "ollama_chat", "openrouter", "mistral", "cohere", "deepseek", "fireworks_ai", "replicate", "perplexity", "xai", "huggingface", "sagemaker", "watsonx", "cloudflare", "voyage", "hosted_vllm", "text-completion-openai", "databricks", "nvidia_nim", "cerebras", "sambanova", "lm_studio"]);
var YAML_LINE = /^(\s*)(-\s+)?([A-Za-z_][\w.-]*)\s*:\s*(.*?)\s*$/;
var unquote = (v) => v.replace(/\s+#.*$/, "").replace(/^&[\w-]+\s+/, "").replace(/^(["'])(.*)\1$/, "$2");
function scanYaml(src, path) {
  if (/^\s*litellm_params\s*:/m.test(src)) return scanShell(src, path);
  const lines = src.split(/\r?\n/);
  const parsed = lines.map((l) => {
    if (/^\s*(#|$)/.test(l)) return null;
    const m = YAML_LINE.exec(l);
    if (!m) return { col: l.search(/\S/), dash: false, key: void 0, value: "" };
    const col = m[1].length + (m[2]?.length ?? 0);
    return { col, dash: !!m[2], key: m[3], value: m[4] };
  });
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const p = parsed[i];
    if (!p?.key || !(YAML_MODEL_KEYS.includes(p.key) || YAML_CONFIG_KEYS.includes(p.key))) continue;
    const viaConfig = !YAML_MODEL_KEYS.includes(p.key);
    if (/#\s*nosec\b/.test(lines[i])) continue;
    const value = unquote(p.value);
    if (!value || !value.includes("/") || /[${}]/.test(value) || looksLocal(value) || !HUB_ID.test(value)) continue;
    if (API_PREFIXES.has(value.split("/")[0].toLowerCase())) continue;
    const sib = [];
    for (let j = i + 1; j < lines.length; j++) {
      const q = parsed[j];
      if (!q) continue;
      if (q.col < p.col || q.dash && q.col <= p.col) break;
      if (q.col === p.col && q.key) sib.push({ key: q.key, value: q.value });
    }
    if (!p.dash) {
      for (let j = i - 1; j >= 0; j--) {
        const q = parsed[j];
        if (!q) continue;
        if (q.col < p.col) break;
        if (q.col === p.col && q.key) {
          sib.push({ key: q.key, value: q.value });
          if (q.dash) break;
        }
      }
    }
    const rev = sib.find((s2) => /revision/i.test(s2.key) && !/tokenizer|code/i.test(s2.key));
    let revision;
    if (rev) {
      const v = unquote(rev.value);
      if (!v || /[${}]/.test(v) || isPinnedRevision(v) && !KEEP_PINNED) continue;
      revision = v;
    }
    const pinned = revision !== void 0 && isPinnedRevision(revision);
    hits.push({ rule: revision ? "pin/hf-floating-revision" : "pin/hf-unpinned", path, line: i + 1, api: `${p.key}:`, repo: value, repoType: "model", revision, syntax: "yaml", ...viaConfig ? { via: "config" } : {}, ...pinned ? { pinned } : {} });
  }
  return [...hits, ...scanShell(src, path)];
}
var MANIFEST_MODEL_KEYS = { model_source: "ray-serve", modelURL: "vllm-stack", hfModelId: "manifest", hf_model_id: "manifest", modelID: "manifest", modelId: "manifest" };
var HF_URI = /hf:\/\/([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)(?:[:@]([\w.-]+))?/g;
var MODEL_FLAG = /--(model[_-]id|model[_-]path|model[_-]name[_-]or[_-]path|model)(?:=|\s+|["']\s*,\s*["'])["']?([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)(?=["'\s,\]]|$)/g;
var REVISION_FLAG = /--(?:model[_-])?revision(?:=|\s+|["']\s*,\s*["'])["']?([\w.-]+)/;
var TRUST_FLAG = /--trust[_-]remote[_-]code\b(?!\s*=\s*["']?false)/i;
function scanManifestModels(src, path) {
  const lines = src.split(/\r?\n/);
  const hits = [];
  const bare = (l) => l.replace(/\s+#.*$/, "");
  const templated = (s2) => /\{\{|\$\{|\$\(/.test(s2);
  const indent = (l) => l.search(/\S/);
  const blockAround = (i) => {
    const col = indent(lines[i]);
    let a = i;
    while (a > 0 && (lines[a - 1].trim() === "" || indent(lines[a - 1]) >= col || /^\s*#/.test(lines[a - 1]))) a--;
    a = Math.max(0, a - 2);
    let b = i;
    while (b + 1 < lines.length && (lines[b + 1].trim() === "" || indent(lines[b + 1]) >= col || /^\s*#/.test(lines[b + 1]))) b++;
    return lines.slice(a, b + 1).filter((l) => !/^\s*#/.test(l)).map(bare).join("\n");
  };
  const underDataset = (i) => {
    let col = indent(lines[i]);
    for (let j = i - 1; j >= 0 && col > 0; j--) {
      const l = lines[j];
      if (!l.trim() || /^\s*#/.test(l)) continue;
      const c = indent(l);
      if (c < col) {
        if (/^\s*-?\s*datasets?\s*:/.test(l)) return true;
        col = c;
      }
    }
    return false;
  };
  const push = (i, api, repo, rev, hint, extra = {}) => {
    if (looksLocal(repo) || !HUB_ID.test(repo)) return;
    const pinned = rev !== void 0 && isPinnedRevision(rev);
    hits.push({ rule: rev ? "pin/hf-floating-revision" : "pin/hf-unpinned", path, line: i + 1, api, repo, repoType: "model", revision: rev, syntax: "yaml", pinHint: hint, ...pinned ? { pinned } : {}, ...extra });
  };
  const docStart = [];
  for (let i = 0, d = 0; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i])) d = i + 1;
    docStart[i] = d;
  }
  const docOf = (i) => {
    const a = docStart[i];
    let b = a;
    while (b < lines.length && !/^---\s*$/.test(lines[b])) b++;
    return lines.slice(a, b).join("\n");
  };
  const kindOf = (i) => /^kind:\s*["']?(\w+)/m.exec(docOf(i))?.[1];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*#/.test(lines[i]) || /#\s*nosec\b/.test(lines[i])) continue;
    const line = bare(lines[i]);
    if (templated(line)) continue;
    const key = YAML_LINE.exec(line);
    const k = key?.[3];
    if (k === "artifactURL") {
      const am = /^["']?(?:huggingface|hf):\/\/([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)\/?["']?$/.exec(key[4].trim());
      if (am) push(i, "artifactURL: huggingface://", am[1], void 0, "aibrix", kindOf(i) === "ModelAdapter" ? { adapter: true } : {});
      continue;
    }
    for (const m of line.matchAll(HF_URI)) {
      if (k === "uri" && (kindOf(i) === "ModelService" || /^\s*modelArtifacts\s*:/m.test(docOf(i)))) {
        const rev = REVISION_FLAG.exec(docOf(i).split("\n").filter((l) => !/^\s*#/.test(l)).map((l) => bare(l).replace(/^\s*-\s+/, " ")).join(" "))?.[1];
        push(i, "modelArtifacts.uri: hf://", m[1], rev && !templated(rev) ? rev : void 0, "llmd-modelservice");
        continue;
      }
      const hint2 = k === "storageUri" ? "kserve-uri" : "uri";
      push(i, `${k ?? "uri"}: hf://`, m[1], m[2], hint2, underDataset(i) ? { repoType: "dataset" } : {});
    }
    const exec = k === "command" ? yamlExecArray(line) : null;
    if (exec && exec.length === 2 && /(^|\/)vllm$/.test(exec[0]) && exec[1] === "serve") {
      const col = indent(lines[i]);
      let j = i + 1;
      const isArgs = (l) => /^\s*args\s*:\s*$/.test(l);
      while (j < lines.length && (!lines[j].trim() || /^\s*#/.test(lines[j]) || indent(lines[j]) > col || indent(lines[j]) === col && !/^\s*-/.test(lines[j]) && !isArgs(lines[j]))) j++;
      if (j < lines.length && indent(lines[j]) === col && isArgs(lines[j])) {
        const items = [];
        for (let q = j + 1; q < lines.length; q++) {
          if (!lines[q].trim() || /^\s*#/.test(lines[q])) continue;
          const m = /^(\s*)-\s+(.*)$/.exec(bare(lines[q]));
          if (!m || m[1].length < col) break;
          items.push({ v: unquote(m[2].trim()), line: q });
        }
        const first = items[0];
        if (first && first.v.includes("/") && !first.v.startsWith("-") && !templated(first.v)) {
          const rev = REVISION_FLAG.exec(items.map((x) => x.v).join(" "))?.[1];
          push(first.line, "vllm serve", first.v, rev && !templated(rev) ? rev : void 0, "engine-arg");
        }
      }
    }
    if (k === "hf" && !key[4].trim() && kindOf(i) === "NIMCache") {
      const col = indent(lines[i]);
      const sib = {};
      let childCol = -1;
      for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || /^\s*#/.test(lines[j]) || indent(lines[j]) > col); j++) {
        if (!lines[j].trim() || /^\s*#/.test(lines[j])) continue;
        if (childCol < 0) childCol = indent(lines[j]);
        const q = YAML_LINE.exec(bare(lines[j]));
        if (q && indent(lines[j]) === childCol) sib[q[3]] = unquote(q[4]);
      }
      const endpoint = sib.endpoint ?? "";
      if (sib.namespace && sib.modelName && /^https?:\/\/(www\.)?huggingface\.co\/?$/.test(endpoint)) {
        const rev = sib.revision && !templated(sib.revision) ? sib.revision : void 0;
        const at2 = lines.findIndex((l, j) => j > i && /^\s*modelName\s*:/.test(l));
        push(at2 >= 0 ? at2 : i, "NIMCache spec.source.hf", `${sib.namespace}/${sib.modelName}`, rev, "nimcache");
      }
    }
    for (const m of line.matchAll(MODEL_FLAG)) {
      const block = blockAround(i);
      const rev = REVISION_FLAG.exec(block)?.[1];
      const kserve = /model[_-]id/.test(m[1]) && /--model_name\b|modelFormat|huggingface/i.test(`${block}
${src.slice(0, 4e3)}`);
      push(i, `--${m[1]}`, m[2], rev && !templated(rev) ? rev : void 0, kserve ? "kserve-arg" : "engine-arg", { trustRemoteCode: TRUST_FLAG.test(block) });
    }
    const hint = key && MANIFEST_MODEL_KEYS[key[3]];
    if (hint) {
      const value = unquote(key[4]);
      if (value.includes("/") && !value.includes("://")) push(i, `${key[3]}:`, value, void 0, hint);
    }
  }
  return hits;
}
function scanOciModelRefs(src) {
  const lines = src.split(/\r?\n/);
  const out = [];
  const digestOf = (r) => /@(sha256:[0-9a-f]{64})$/i.exec(r)?.[1] ?? null;
  const bare = (l) => l.replace(/\s+#.*$/, "");
  const parentKey = (i) => {
    const col = lines[i].search(/\S/);
    for (let j = i - 1; j >= 0; j--) {
      if (!lines[j].trim() || /^\s*#/.test(lines[j])) continue;
      if (lines[j].search(/\S/) < col) return YAML_LINE.exec(bare(lines[j]))?.[3];
    }
    return void 0;
  };
  let kind = "";
  for (let i = 0; i < lines.length; i++) {
    const l = bare(lines[i]);
    if (/^---\s*$/.test(l)) {
      kind = "";
      continue;
    }
    const km = /^kind:\s*["']?(\w+)/.exec(l);
    if (km) kind = km[1];
    if (/^\s*#/.test(lines[i]) || /\{\{|\$\{/.test(l)) continue;
    const key = YAML_LINE.exec(l);
    if (!key) continue;
    const v = unquote(key[4]);
    const k = key[3];
    const uri = /^(oci|kit):\/\/(\S+)$/.exec(v);
    if (uri && (k === "storageUri" || k === "uri")) out.push({ line: i + 1, api: `${k}: ${uri[1]}://`, ref: `${uri[1]}://${uri[2]}`, digest: digestOf(uri[2]), pinnable: true });
    else if (k === "modelRef" && v && /model\.csi\.modelpack\.org/.test(lines.slice(Math.max(0, i - 6), i).join("\n"))) out.push({ line: i + 1, api: "ModelPack csi modelRef", ref: v, digest: digestOf(v), pinnable: true });
    else if (k === "modelPuller" && kind === "NIMCache" && v && parentKey(i) === "ngc") out.push({ line: i + 1, api: "NIMCache modelPuller", ref: v, digest: digestOf(v), pinnable: true });
    else if (k === "repository" && kind === "NIMService" && v && /^\s*image\s*:\s*$/.test(bare(lines[i - 1] ?? ""))) {
      const tag = lines.slice(i + 1, i + 6).map((x) => /^\s*tag\s*:\s*(.+)$/.exec(bare(x))?.[1]).find(Boolean);
      out.push({ line: i + 1, api: "NIMService image", ref: `${v}:${tag ? unquote(tag) : ""}`, digest: null, pinnable: false });
    }
  }
  return out;
}
var OLLAMA_HUB_DOC = "https://huggingface.co/docs/hub/en/ollama";
var OLLAMA_IMPORT_DOC = "https://github.com/ollama/ollama/blob/main/docs/import.mdx";
var NIM_CONFIG_DOC = "https://docs.nvidia.com/nim/large-language-models/latest/configuration.html";
function manifestPinFix(hint, id, sha) {
  switch (hint) {
    case "kserve-uri":
      return `storageUri: hf://${id}:${sha} (KServe reads hf://owner/model[:revision])`;
    case "uri":
      return `hf://${id}:${sha} where the chart passes the address to KServe's storage initializer; otherwise download that commit to a volume (hf download ${id} --revision ${sha}) and point the chart at the volume`;
    case "kserve-arg":
      return `- --model_revision=${sha} next to --model_id (the KServe Hugging Face runtime's flag)`;
    case "engine-arg":
      return `--revision ${sha} in the same argument list`;
    case "ray-serve":
      return `revision: ${sha} under engine_kwargs of this llm_config (Ray Serve passes engine_kwargs to vLLM)`;
    case "vllm-stack":
      return `"--revision", "${sha}" in this model's vllmConfig.extraArgs`;
    case "manifest":
      return `state commit ${sha} where this format takes a revision; if it takes none, download that commit to a volume (hf download ${id} --revision ${sha}) and serve from the volume`;
    case "ollama":
      return `Ollama's hf.co/${id} reference has no place for a commit (the tag after the colon picks a quantization or a file: ${OLLAMA_HUB_DOC}), so it pulls what the repository has that day. To hold one revision, download the GGUF at a commit (hf download ${id} <file>.gguf --revision ${sha} --local-dir <dir>), write a Modelfile with FROM <dir>/<file>.gguf, and build it with ollama create <name> (${OLLAMA_IMPORT_DOC})`;
    case "aibrix":
      return `AIBrix's artifactURL has no place for a commit (pkg/controller/modeladapter/utils.go reads the whole huggingface:// path as the repository id), so every load takes what ${id} has on main. To hold one commit, copy it (hf download ${id} --revision ${sha} --local-dir <dir>) to s3:// or a volume and point artifactURL there`;
    case "nimcache":
      return `revision: ${sha} under spec.source.hf of this NIMCache (the NIM operator's HuggingFaceHubSource takes a commit, a branch or a tag)`;
    case "llmd-modelservice":
      return `--revision ${sha} in the decode (and prefill) container's args: llm-d passes the hf:// path to vLLM as the model and takes no revision in the URI`;
    case "nim":
      return `NIM's hf:// source has no documented revision, so the container loads what ${id} has on main when it starts. To hold one commit, download it (hf download ${id} --revision ${sha} --local-dir <dir>) and point NIM_MODEL_PATH (NIM_MODEL_NAME before NIM 2.0) at that directory, which both accept (${NIM_CONFIG_DOC})`;
  }
}
var MODEL_ENV = /^(HF_|HUGGING_FACE_HUB_|VLLM_|TGI_|TEI_)?MODEL(_ID|_NAME|_REPO|_NAME_OR_PATH)?$/;
var REVISION_ENV = /^(HF_|VLLM_|TGI_|TEI_)?(MODEL_)?REVISION$/;
var CODE_REVISION_ENV = /CODE_REVISION$/;
function envPairs(src) {
  const out = [];
  const lines = src.split(/\r?\n/);
  const q = (v) => unquote(v.trim());
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*#/.test(l) || /#\s*nosec\b/.test(l)) continue;
    let m = /^\s*-\s+name\s*:\s*["']?([A-Z][A-Z0-9_]*)["']?\s*$/.exec(l);
    if (m) {
      const nx = /^\s*value\s*:\s*(.+?)\s*$/.exec(lines[i + 1] ?? "");
      if (nx) out.push({ key: m[1], value: q(nx[1]), line: i + 1 });
      continue;
    }
    if (m = /^\s*(?:-\s+)?["']?([A-Z][A-Z0-9_]*)=([^\s"']+)["']?\s*$/.exec(l)) {
      out.push({ key: m[1], value: q(m[2]), line: i + 1 });
      continue;
    }
    if (m = /^\s*([A-Z][A-Z0-9_]*)\s*:\s*(\S.*?)\s*$/.exec(l)) {
      out.push({ key: m[1], value: q(m[2]), line: i + 1 });
      continue;
    }
    if (m = /^\s*(?:ENV|export)\s+(.+)$/.exec(l)) {
      const body = m[1].replace(/\s*\\\s*$/, "");
      const kv = [...body.matchAll(/([A-Z][A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g)];
      if (kv.length) for (const x of kv) out.push({ key: x[1], value: q(x[2]), line: i + 1 });
      else {
        const sp = /^([A-Z][A-Z0-9_]*)\s+(\S+)\s*$/.exec(body);
        if (sp) out.push({ key: sp[1], value: q(sp[2]), line: i + 1 });
      }
    }
  }
  return out;
}
function scanEnvModels(src, path, syntax) {
  const pairs2 = envPairs(src);
  const rev = pairs2.find((p) => REVISION_ENV.test(p.key) && !CODE_REVISION_ENV.test(p.key));
  const codeRevision = pairs2.some((p) => CODE_REVISION_ENV.test(p.key));
  const trustRemoteCode = pairs2.some((p) => /TRUST_REMOTE_CODE$/.test(p.key) && /^(1|true|yes)$/i.test(p.value));
  const hits = [];
  for (const p of pairs2) {
    if (!MODEL_ENV.test(p.key)) continue;
    const v = p.value;
    if (!v.includes("/") || /[${}]/.test(v) || looksLocal(v) || !HUB_ID.test(v) || API_PREFIXES.has(v.split("/")[0].toLowerCase())) continue;
    const revision = rev && !/[${}]/.test(rev.value) ? rev.value : void 0;
    const pinned = revision !== void 0 && isPinnedRevision(revision);
    hits.push({ rule: revision ? "pin/hf-floating-revision" : "pin/hf-unpinned", path, line: p.line, api: `env ${p.key}`, repo: v, repoType: "model", revision, syntax, via: "env", trustRemoteCode, ...pinned ? { pinned } : {}, ...codeRevision ? { codeRevision } : {} });
  }
  return hits;
}
function scanNotebook(raw, path) {
  let nb;
  try {
    nb = JSON.parse(raw);
  } catch {
    return [];
  }
  const rawStarts = lineStarts(raw);
  let cursor = 0;
  const py = [];
  const pyMap = [];
  const shell = [];
  const shellMap = [];
  for (const cell2 of nb.cells ?? []) {
    const parts = Array.isArray(cell2.source) ? cell2.source : typeof cell2.source === "string" ? cell2.source.split(/(?<=\n)/) : [];
    const at2 = [];
    for (const part of parts) {
      const enc = JSON.stringify(part);
      const found = raw.indexOf(enc, cursor);
      if (found >= 0) {
        at2.push(lineAt(rawStarts, found));
        cursor = found + enc.length;
      } else at2.push(at2[at2.length - 1] ?? lineAt(rawStarts, cursor));
    }
    if (cell2.cell_type !== "code") continue;
    const ls = parts.join("").split("\n");
    const where2 = (i) => at2[i] ?? at2[at2.length - 1] ?? 1;
    const shellCell = /^\s*%%(bash|sh|script)\b/.test(ls[0] ?? "");
    ls.forEach((l, i) => {
      const isShell = shellCell ? i > 0 : /^\s*!/.test(l);
      shell.push(isShell ? l.replace(/^\s*!/, "") : "");
      shellMap.push(where2(i));
      py.push(shellCell || /^\s*[!%]/.test(l) ? "" : l);
      pyMap.push(where2(i));
    });
  }
  return [
    ...scanPython(py.join("\n"), path, (l) => pyMap[l - 1] ?? 1),
    ...scanShell(shell.join("\n"), path, (l) => shellMap[l - 1] ?? 1)
  ].sort((a, b) => a.line - b.line);
}
function scanPins(path, text2) {
  switch (pinFileKind(path)) {
    case "python":
      return scanPython(text2, path);
    case "notebook":
      return scanNotebook(text2, path);
    case "shell":
      return [...scanShell(text2, path), ...scanNimModels(text2, path, "shell")].sort((a, b) => a.line - b.line);
    case "modelfile":
      return scanModelfile(text2, path);
    case "yaml": {
      const own = [...scanYaml(text2, path), ...scanNimModels(text2, path, "yaml")];
      const seen = new Set(own.map((h) => `${h.line}|${h.repo}`));
      const uris = scanManifestModels(text2, path).filter((h) => (h.pinHint === "kserve-uri" || h.pinHint === "uri") && !h.pinned && !seen.has(`${h.line}|${h.repo}`));
      return [...own, ...uris].sort((a, b) => a.line - b.line);
    }
    default:
      return [];
  }
}
function scanModelRefs(path, text2) {
  KEEP_PINNED = true;
  try {
    const refKind = refFileKind(path);
    if (refKind === "adapter") return scanAdapterConfig(text2, path);
    if (refKind === "json-config") return scanConfigJson(text2, path);
    const kind = pinFileKind(path);
    const env = kind === "yaml" || kind === "shell" ? scanEnvModels(text2, path, kind) : [];
    const manifest = kind === "yaml" ? scanManifestModels(text2, path) : [];
    const hits = [...scanPins(path, text2).filter((h) => h.repo), ...env, ...manifest];
    const seen = /* @__PURE__ */ new Set();
    return hits.filter((h) => {
      const k = `${h.line}|${h.repo}|${h.revision ?? ""}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  } finally {
    KEEP_PINNED = false;
  }
}
function pinSpelling(syntax, sha) {
  return syntax === "python" ? `revision="${sha}"` : syntax === "shell" ? `--revision ${sha}` : syntax === "json" ? `"revision": "${sha}"` : `model_revision: ${sha}`;
}
function fromPinCheck(hits, opts = {}) {
  return hits.map((h) => {
    const meta = PIN_RULE_META[h.rule];
    const what = !h.repo ? `${h.api} with a repo id from a variable` : h.syntax === "python" ? `${h.api}("${h.repo}")` : h.pinHint === "ollama" ? `${h.api} hf.co/${h.repo}` : h.pinHint === "nim" ? `${h.api}=hf://${h.repo}` : `${h.api} ${h.repo}`;
    const noPinSyntax = h.pinHint === "ollama" || h.pinHint === "nim";
    const title = noPinSyntax ? `${what} has no revision, and ${h.pinHint === "ollama" ? "Ollama's hf.co reference" : "NIM's hf:// source"} cannot take one: it loads whatever main is when it runs` : h.rule === "pin/hf-floating-revision" ? `${what} pins "${h.revision}", a name that can move, not a commit` : h.rule === "pin/hf-unpinned-dynamic" ? `${what} and no revision` : `${what} has no revision: it loads whatever main is when the job runs`;
    const key = h.repo ? `${h.repoType}:${h.repo}` : void 0;
    const sha = key ? opts.shas?.[key] : void 0;
    const base = h.repoType === "dataset" ? "datasets/" : "";
    const spell = (x) => h.pinHint && h.repo ? manifestPinFix(h.pinHint, h.repo, x) : pinSpelling(h.syntax, x);
    const pin = sha ? `Pin ${spell(sha)} (the commit main pointed at${opts.resolvedOn ? ` on ${opts.resolvedOn}` : ""}).` : h.repo ? `Pin a full 40-character commit: ${spell("<sha>")}, from https://huggingface.co/${base}${h.repo}/commits/main (\`neurarch pin-check --resolve\` looks it up).` : `If the value is a Hub id, pass a commit with it: ${pinSpelling(h.syntax, "<sha>")}.`;
    const annotate = (/ download$/.test(h.api) || h.api === "trtllm-serve") && h.repo ? ` Put \`# renovate: hf-model=${h.repo}\` on the line above so Renovate finds the pin.` : "";
    const renovate = h.repoType === "model" ? ` Then extend ${RENOVATE_PRESET_URL} in renovate.json: Renovate opens a PR when a tracked model's main moves, linking what changed (${CHANGE_FEEDS_URL}).${annotate}` : "";
    const fix = noPinSyntax && h.repo ? `${manifestPinFix(h.pinHint, h.repo, sha ?? "<sha>")}.` : `${pin}${renovate}`;
    return {
      checker: "pin",
      rule: h.rule,
      severity: meta.severity,
      title,
      detail: `${meta.code}, aligned with Bandit ${meta.bandit}. ${meta.summary}`,
      fix,
      ...h.repo ? { model: h.repo } : {},
      path: h.path,
      line: h.line
    };
  });
}
var ARCHIVED_ENGINES = {
  tgi: {
    label: "Text Generation Inference (TGI)",
    pattern: /\btext-generation-launcher\b|ghcr\.io\/huggingface\/text-generation-inference|\btext-generation-inference:[\w.-]+/,
    lastRelease: "v3.3.7 (2025-12-19)",
    url: "https://github.com/huggingface/text-generation-inference"
  }
};
function archivedEnginesIn(text2) {
  return Object.keys(ARCHIVED_ENGINES).filter((k) => ARCHIVED_ENGINES[k].pattern.test(text2));
}
function archivedEngineFinding(engine) {
  const e = ARCHIVED_ENGINES[engine];
  return {
    lane: "hygiene",
    severity: "low",
    kind: "engine-archived",
    message: `${e.label} is archived on GitHub; its last release is ${e.lastRelease}. It keeps running, but no release will fix what breaks next, and new models will not be added.`,
    fix: "plan a move to a maintained engine (vLLM or SGLang read the same Hub models); neurarch serve-check checks the new launch before it goes live",
    url: e.url
  };
}

// src/utils/policy/sarif.ts
var SARIF_SCHEMA = "https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json";
var LEVEL = { block: "error", warn: "warning", info: "note", off: "none" };
var PROBLEM = { block: "error", warn: "warning", info: "recommendation", off: "recommendation" };
var PRECISION = { layout: "very-high", serve: "very-high", "data-fit": "very-high", lint: "very-high", change: "high", memory: "high", budget: "very-high", policy: "very-high", admission: "high", pin: "high" };
var CHECKER_TEXT = {
  layout: "Parallel layout pre-check: TP / PP / DP / CP / EP legality against the model, per-stage balance and memory, derived from the config, not timed.",
  serve: "Serving launch pre-check (vLLM, SGLang, llama.cpp): parallelism, context length, weights plus KV cache per GPU, dtype and quantization against the card, chat template and sampler defaults, derived from the config files.",
  "data-fit": "Data fit pre-check: the data the job feeds (sequence length, tokenizer, labels, image size, channels) against what the config accepts. A failure crashes on the first batch.",
  memory: "Memory plan: the predicted training or inference peak, with the policy headroom, against the card. An estimate with a calibrated error, not a measurement.",
  lint: "Graph lint over the model reconstructed from config.json.",
  change: "Change record gate (LoRA, quantization, serving card) over the base model.",
  budget: "Budget line from the repository policy file (.neurarch.yml).",
  policy: "The repository policy file itself: waivers that expired, have no owner, or took a default expiry.",
  admission: "Admission verdict from a scheduler hook (SkyPilot, SLURM).",
  pin: "Hugging Face download pinning (neurarch pin-check), aligned with Bandit B615: a download without a commit sha loads whatever the branch points at when the job runs."
};
var slug = (s2) => s2.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "run";
var humanize = (rule) => {
  const [ns, id] = rule.split("/");
  return `${ns}: ${(id ?? "").replace(/-/g, " ")}`;
};
function buildSarif(input) {
  const shown = input.judged.filter((j) => j.effective !== "off" && (input.includeExisting || j.baseline !== "existing"));
  const ruleIds = [...new Set(shown.map((j) => j.rule))].sort();
  const rules = ruleIds.map((id) => {
    const first = shown.find((j) => j.rule === id);
    const level = first.effective;
    const meta = PIN_RULE_META[id];
    const full = `${CHECKER_TEXT[first.checker] ?? "Neurarch pre-check."} Rule ${id}${meta ? ` (${meta.code}). ${meta.summary}` : "."}`;
    const help = [`Example from this run: ${first.title}.`, first.detail ?? null, first.fix ? `Fix: ${first.fix}` : null].filter(Boolean).join("\n\n");
    return {
      id,
      name: id.replace(/[/-](\w)/g, (_, c) => c.toUpperCase()),
      shortDescription: { text: humanize(id) },
      fullDescription: { text: full },
      help: { text: help, markdown: `**${humanize(id)}**

${help}

Severity in this repo is set by \`.neurarch.yml\` (\`rules: { ${id}: off | info | warn | block }\`).` },
      defaultConfiguration: { level: LEVEL[level] },
      ...meta ? { helpUri: "https://www.neurarch.com/changes-feeds/" } : {},
      properties: { precision: PRECISION[first.checker] ?? "high", "problem.severity": PROBLEM[level], tags: ["neurarch", first.checker, ...meta ? [meta.code, `bandit-${meta.bandit}`, "external/cwe/cwe-494"] : []] }
    };
  });
  const ruleIndex = new Map(ruleIds.map((id, i) => [id, i]));
  const texts = /* @__PURE__ */ new Map();
  const text2 = (p) => {
    if (!texts.has(p)) texts.set(p, input.readText(p));
    return texts.get(p);
  };
  const hashes = /* @__PURE__ */ new Map();
  const hashOf = (p, line) => {
    const t = text2(p);
    if (t == null) return void 0;
    if (!hashes.has(p)) hashes.set(p, allLineHashes(t));
    return hashes.get(p).get(line);
  };
  const results = shown.map((j) => {
    let uri;
    let line;
    if (j.path && j.line) {
      uri = j.path;
      line = j.line;
    } else if (j.path ?? input.source) {
      uri = j.path ?? input.source;
      line = anchorLine(j.rule, j.model ?? input.model, text2(uri), input.changed?.get(uri)).line;
    } else if (input.policyFile) {
      uri = input.policyFile;
      line = 1;
    }
    const lh = uri && line ? hashOf(uri, line) : void 0;
    const msg = [j.title, j.fix ? `Fix: ${j.fix}` : null, j.waiver ? `Waived by ${j.waiver.owner} until ${j.waiver.expires}: ${j.waiver.reason}` : null].filter(Boolean).join(" ");
    return {
      ruleId: j.rule,
      ruleIndex: ruleIndex.get(j.rule),
      level: LEVEL[j.effective],
      message: { text: msg },
      locations: uri ? [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: line ?? 1 } } }] : [{ logicalLocations: [{ name: j.model ?? input.model ?? "model", kind: "module" }] }],
      partialFingerprints: { ...lh ? { primaryLocationLineHash: lh } : {}, "neurarchFinding/v1": j.fingerprint },
      ...j.baseline ? { baselineState: j.baseline === "existing" ? "unchanged" : "new" } : {},
      ...j.waiver ? { suppressions: [{ kind: j.waiver.kind === "inline" ? "inSource" : "external", status: "accepted", justification: `${j.waiver.reason} (owner ${j.waiver.owner}, expires ${j.waiver.expires})` }] } : {},
      properties: { checker: j.checker, ...j.model ?? input.model ? { model: j.model ?? input.model } : {}, checkerSeverity: j.severity }
    };
  });
  const scope = slug(input.source ?? input.model ?? "run");
  return {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [{
      tool: { driver: { name: "neurarch", informationUri: "https://neurarch.com", semanticVersion: input.toolVersion, rules } },
      automationDetails: { id: `neurarch/${input.command}/${scope}/` },
      results,
      ...input.policyFile ? { properties: { policyFile: input.policyFile } } : {}
    }]
  };
}

// src/utils/policy/adapterCheck.ts
var LORA_SUFFIX = /\.(lora_A|lora_B|lora_embedding_A|lora_embedding_B|lora_magnitude_vector)(\.[\w-]+)?(\.weight)?$/;
var GENERIC = /* @__PURE__ */ new Set(["model", "base_model"]);
function loraModulePaths(tensorNames) {
  const out = /* @__PURE__ */ new Set();
  for (const n of tensorNames) {
    const m = LORA_SUFFIX.exec(n);
    if (!m) continue;
    out.add(n.slice(0, m.index).replace(/^base_model\.model\./, ""));
  }
  return [...out].sort();
}
var inc = (o, k) => {
  o[k] = (o[k] ?? 0) + 1;
};
var top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1])[0]?.[0];
var sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
function adapterLayout(adapterTensors, baseTensors) {
  const paths = loraModulePaths(adapterTensors);
  const mods = /* @__PURE__ */ new Set();
  for (const n2 of baseTensors) mods.add(n2.replace(/\.(weight|bias)$/, ""));
  if (!paths.length || !mods.size) return null;
  const tails = /* @__PURE__ */ new Map();
  for (const m of mods) {
    const parts = m.split(".");
    for (let i = 0; i < parts.length; i++) {
      const t = parts.slice(i).join(".");
      if (!tails.has(t)) tails.set(t, m);
    }
  }
  const r = { modules: paths.length, exact: 0, sameLayout: 0, missingWrapper: {}, extraWrapper: {}, noMatch: 0, tiedHead: 0, verdict: "mixed" };
  const storesHead = [...mods].some((m) => m === "lm_head" || m.endsWith(".lm_head"));
  for (const p of paths) {
    if (mods.has(p)) {
      r.exact++;
      continue;
    }
    if (!storesHead && (p === "lm_head" || p.endsWith(".lm_head"))) {
      r.tiedHead++;
      continue;
    }
    const parts = p.split(".");
    let at2 = -1;
    let base = "";
    for (let i = 0; i < parts.length && parts.length - i >= 3; i++) {
      const hit2 = tails.get(parts.slice(i).join("."));
      if (hit2) {
        at2 = i;
        base = hit2;
        break;
      }
    }
    if (at2 < 0) {
      r.noMatch++;
      continue;
    }
    const bparts = base.split(".");
    const pa = parts.slice(0, at2).filter((s2) => !GENERIC.has(s2));
    const pb = bparts.slice(0, bparts.length - (parts.length - at2)).filter((s2) => !GENERIC.has(s2));
    const sa = new Set(pa);
    const sb = new Set(pb);
    if ([...pa].sort().join(".") === [...pb].sort().join(".")) r.sameLayout++;
    else if (pa.every((s2) => sb.has(s2))) inc(r.missingWrapper, [...sb].filter((s2) => !sa.has(s2)).sort().join("."));
    else if (pb.every((s2) => sa.has(s2))) inc(r.extraWrapper, [...sa].filter((s2) => !sb.has(s2)).sort().join("."));
    else r.noMatch++;
  }
  const missing = sum(r.missingWrapper);
  const extra = sum(r.extraWrapper);
  const n = r.modules - r.tiedHead;
  if (r.exact + r.sameLayout === n) r.verdict = "match";
  else if (r.noMatch === n) r.verdict = "no-match";
  else if (missing >= n * 0.9) {
    r.verdict = "missing-wrapper";
    r.wrapper = top(r.missingWrapper);
  } else if (extra >= n * 0.9) {
    r.verdict = "extra-wrapper";
    r.wrapper = top(r.extraWrapper);
  }
  return r;
}
function versionBefore(version, than) {
  const m = version ? /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version) : null;
  if (!m) return void 0;
  const v = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  for (let i = 0; i < 3; i++) if (v[i] !== than[i]) return v[i] < than[i];
  return false;
}
var VLLM_WRAPPER_FIX = [0, 33, 0];
var VLLM_RSLORA_SINCE = [0, 7, 0];
var VLLM_RSLORA_PR = "https://github.com/vllm-project/vllm/pull/6909";
var VLLM_DORA_SRC = "https://github.com/vllm-project/vllm/blob/6d779a4ff1f8d1e5dd4c7990bb8c314f40b9cba5/vllm/lora/peft_helper.py";
var SGLANG_LORA_SRC = "https://github.com/sgl-project/sglang/blob/db88d15323728480c2bc1c7bc4fbd55609fcfec6/python/sglang/srt/lora/lora.py";
var SGLANG_DORA_SRC = "https://github.com/sgl-project/sglang/blob/db88d15323728480c2bc1c7bc4fbd55609fcfec6/python/sglang/srt/lora/lora_manager.py";
function adapterScalingFindings(a) {
  const out = [];
  const e = a.engine;
  if (!e) return out;
  const where2 = e.version ? `${e.name === "vllm" ? "vLLM" : "SGLang"} ${e.version}` : e.name === "vllm" ? "vLLM" : "SGLang";
  if (a.dora) {
    out.push(e.name === "vllm" ? { lane: "behavior", severity: "high", kind: "adapter-dora", message: `adapter_config.json sets use_dora: vLLM does not support DoRA and refuses the adapter at load ("vLLM does not yet support DoRA.", from 0.6.5 through main on 2026-11-29).`, fix: "Merge the DoRA adapter into the base and serve the merged weights, or serve it through PEFT.", url: VLLM_DORA_SRC } : { lane: "behavior", severity: "high", kind: "adapter-dora", message: `adapter_config.json sets use_dora: SGLang refuses DoRA adapters at load ("LoRA serving currently doesn't support DoRA adapters", main on 2026-11-29).`, fix: "Merge the DoRA adapter into the base and serve the merged weights, or serve it through PEFT.", url: SGLANG_DORA_SRC });
  }
  if (a.rslora) {
    const what = "adapter_config.json sets use_rslora, so PEFT scales the update by lora_alpha / sqrt(r); an engine that ignores it scales by lora_alpha / r and serves different output with no error";
    if (e.name === "sglang") out.push({ lane: "behavior", severity: "high", kind: "adapter-rslora", message: `${what}. ${where2} scales every adapter by lora_alpha / r (main on 2026-11-29 does not read use_rslora).`, fix: "Merge the adapter into the base before serving, or re-export it with use_rslora false and lora_alpha multiplied by sqrt(r), which gives the same update under alpha / r scaling.", url: SGLANG_LORA_SRC });
    else {
      const old = versionBefore(e.version, VLLM_RSLORA_SINCE);
      if (old === true) out.push({ lane: "behavior", severity: "high", kind: "adapter-rslora", message: `${what}. ${where2} ignores use_rslora: rsLoRA scaling is applied from vLLM 0.7.0.`, fix: "Serve on vLLM 0.7.0 or later, or merge the adapter into the base before serving.", url: VLLM_RSLORA_PR });
      else if (old === void 0) out.push({ lane: "behavior", severity: "medium", kind: "adapter-rslora", message: `${what}. vLLM applies rsLoRA from 0.7.0 and ignores it before; the engine version is not in this file.`, fix: "State the vLLM version (a pinned image or vllm==), and serve on 0.7.0 or later.", url: VLLM_RSLORA_PR });
    }
  }
  return out;
}
function assessAdapter(a) {
  const out = [];
  const l = a.layout;
  if (l?.verdict === "missing-wrapper" && l.wrapper === "language_model") {
    const before = a.engine?.name === "vllm" ? versionBefore(a.engine.version, VLLM_WRAPPER_FIX) : void 0;
    const where2 = a.engine?.name === "vllm" && a.engine.version ? `vLLM ${a.engine.version}` : "vLLM";
    const what = `${l.modules} of this adapter's modules are named without the language_model level that ${a.base} keeps them under (usually because it was trained through a text-only class).`;
    if (before === true) out.push({ lane: "behavior", severity: "high", kind: "adapter-noop-wrapper", message: `${what} ${where2} loads it without an error and applies none of it: the output is the base model's. Fixed in vLLM 0.33.0.`, fix: "Serve on vLLM 0.33.0 or later, or merge the adapter into the base before serving.", url: "https://github.com/vllm-project/vllm/issues/34186" });
    else if (before === false) out.push({ lane: "behavior", severity: "low", kind: "adapter-wrapper-layout", message: `${what} ${where2} applies it (fixed in 0.33.0); earlier versions loaded it and applied none of it.`, url: "https://github.com/vllm-project/vllm/issues/34186" });
    else out.push({ lane: "behavior", severity: "medium", kind: "adapter-noop-wrapper", message: `${what} vLLM 0.32.0 and earlier load such an adapter without an error and apply none of it; 0.33.0 and later apply it. The engine version is not in this file.`, fix: "Check the vLLM version this is served on, and compare one output with and without the adapter before go-live.", url: "https://github.com/vllm-project/vllm/issues/34186" });
  } else if (l?.verdict === "missing-wrapper") {
    out.push({ lane: "behavior", severity: "low", kind: "adapter-wrapper-layout", message: `${l.modules} of this adapter's modules are named without the ${l.wrapper} level that ${a.base} keeps them under. PEFT resolves that through the class it was trained with; a serving engine that matches full paths may apply none of it.`, fix: "Compare one output with and without the adapter on the engine you serve with." });
  } else if (l?.verdict === "no-match") {
    out.push({ lane: "behavior", severity: "high", kind: "adapter-no-match", message: `None of this adapter's ${l.modules} target modules exists in ${a.base}. It was trained for a different model, or the base named here is the wrong one.` });
  } else if (l && l.noMatch > 0 && l.verdict !== "match") {
    out.push({ lane: "behavior", severity: "medium", kind: "adapter-partial-match", message: `${l.noMatch} of this adapter's ${l.modules} target modules ${l.noMatch === 1 ? "does" : "do"} not exist in ${a.base}.` });
  }
  if (a.recordedBase && a.recordedBase.toLowerCase() !== a.base.toLowerCase()) {
    out.push({ lane: "behavior", severity: "medium", kind: "adapter-base-differs", message: `adapter_config.json says this adapter was trained on ${a.recordedBase}; this file serves it on ${a.base}.`, fix: "Confirm the two are the same weights (a quantized or renamed copy is fine; a different fine-tune is not)." });
  }
  out.push(...adapterScalingFindings(a));
  if (a.baseCommitRecorded === false) {
    out.push({ lane: "hygiene", severity: "low", kind: "adapter-base-unpinned", message: `The adapter's config names its base (${a.recordedBase ?? a.base}) without a commit, so nothing records which revision it was trained against.`, fix: 'Add "revision": "<base commit>" to adapter_config.json when you export the adapter.' });
  }
  return out;
}

// src/utils/policy/gate.ts
function pythonGateLaunches(src) {
  return pythonLaunchesIn(src).map((l) => ({
    command: [...Object.entries(l.env).map(([k, v]) => `${k}=${v}`), ...l.words].map(quote).join(" "),
    engine: "vllm",
    modelId: l.modelId,
    ...l.revision ? { revision: l.revision } : {},
    line: l.line,
    ...l.unresolved.length ? { unresolved: l.unresolved } : {}
  }));
}
var quote = (w) => /[\s"'$`\\]/.test(w) || w === "" ? `'${w.replace(/'/g, `'\\''`)}'` : w;
function launchesIn(commands) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const exported = {};
  for (const words of commands) {
    if ((words[0] === "export" || words[0] === "ENV") && words.length > 1) {
      const pairs2 = words.slice(1);
      if (words[0] === "ENV" && pairs2.length === 2 && !pairs2[0].includes("=")) exported[pairs2[0]] = pairs2[1];
      else for (const w of pairs2) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w);
        if (m) exported[m[1]] = m[2];
      }
      continue;
    }
    let start = -1;
    let engine = "vllm";
    for (let i = 0; i < words.length - 1; i++) {
      const w = words[i];
      const nx = words[i + 1];
      if ((w === "vllm" || w.endsWith("/vllm")) && nx === "serve") {
        start = i;
        engine = "vllm";
        break;
      }
      if ((w === "sglang" || w.endsWith("/sglang")) && nx === "serve") {
        start = i;
        engine = "sglang";
        break;
      }
      if (w === "-m" && /^vllm\.entrypoints\.(openai\.)?api_server$/.test(nx)) {
        start = Math.max(0, i - 1);
        engine = "vllm";
        break;
      }
      if (w === "-m" && nx === "sglang.launch_server") {
        start = Math.max(0, i - 1);
        engine = "sglang";
        break;
      }
    }
    if (start < 0) continue;
    const rest = words.slice(start);
    if (rest.some((w) => /\$\{?[A-Za-z_]|\{\{/.test(w))) continue;
    const env = { ...exported };
    for (const w of words.slice(0, start)) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w);
      if (m) env[m[1]] = m[2];
    }
    const envWords = Object.entries(env).map(([k, v]) => `${k}=${v}`);
    const flag = (names) => {
      for (let i = 0; i < rest.length; i++) {
        const eq = /^(--[\w-]+)=(.*)$/.exec(rest[i]);
        if (eq && names.includes(eq[1])) return eq[2];
        if (names.includes(rest[i])) return rest[i + 1];
      }
      return void 0;
    };
    const serveAt = rest.indexOf("serve");
    const positional = serveAt >= 0 && rest[serveAt + 1] && !rest[serveAt + 1].startsWith("-") ? rest[serveAt + 1] : void 0;
    const model = positional ?? flag(["--model", "--model-path"]);
    const command = [...envWords, ...rest].map(quote).join(" ");
    if (seen.has(command)) continue;
    seen.add(command);
    const revision = flag(["--revision"]);
    out.push({ command, engine, ...model && /^[\w.-]+\/[\w.-]+$/.test(model) ? { modelId: model } : {}, ...revision && !revision.startsWith("-") ? { revision } : {} });
  }
  return out;
}
var ENGINE_LABEL = { ollama: "Ollama", "tensorrt-llm": "TensorRT-LLM", nim: "NVIDIA NIM", tgi: "Text Generation Inference", "llama.cpp": "llama.cpp" };
var HUB_REPO = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/;
var TRTLLM_NOT_SERVE = /* @__PURE__ */ new Set(["disaggregated", "disaggregated_mpi_worker", "embeddings", "mm_embedding_serve", "rerank", "mooncake_master", "mooncake_pool_report"]);
function launchesNotModelledIn(text2, path = "") {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (l) => {
    const k = `${l.engine}|${l.command}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(l);
    }
  };
  const short3 = (w) => {
    const s2 = w.join(" ");
    return s2.length > 160 ? `${s2.slice(0, 157)}...` : s2;
  };
  const base = path.split("/").pop() ?? path;
  const modelfile = /^Modelfile(?:[.-][\w.-]+)?$/.test(base) || /\.modelfile$/i.test(base);
  const raw = text2.split(/\r?\n/);
  const nimModel = /\bNIM_MODEL_(?:NAME|PATH)["']?\s*[=:]\s*["']?hf:\/\/([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)/.exec(text2)?.[1] ?? /-\s+name\s*:\s*["']?NIM_MODEL_(?:NAME|PATH)["']?\s*\n\s*value\s*:\s*["']?hf:\/\/([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)/.exec(text2)?.[1];
  for (let i = 0; i < raw.length; i++) {
    if (/^\s*#/.test(raw[i])) continue;
    const start = i;
    let line = raw[i].replace(/(^|\s)#.*$/, "");
    while (/\\\s*$/.test(line) && i + 1 < raw.length) {
      i++;
      line = line.replace(/\\\s*$/, " ") + (/^\s*#/.test(raw[i]) ? "" : raw[i].replace(/(^|\s)#.*$/, ""));
    }
    const at2 = start + 1;
    if (modelfile) {
      const m = /^\s*FROM\s+(\S+)\s*$/i.exec(line);
      if (m) {
        const ref = ollamaHubRef(m[1]);
        add({ engine: "ollama", line: at2, command: line.trim(), ...ref ? { modelId: ref.repo } : {} });
      }
      continue;
    }
    for (const m of line.matchAll(/\bnvcr\.io\/nim\/[\w./-]+(?::[\w.-]+)?/g)) add({ engine: "nim", line: at2, command: m[0], ...nimModel && /\/(?:llm-nim|model-free-nim)(?::|$)/.test(m[0]) ? { modelId: nimModel } : {} });
    if (/ghcr\.io\/huggingface\/text-generation-inference/.test(line) && !/text-generation-launcher/.test(text2)) add({ engine: "tgi", line: at2, command: (/ghcr\.io\/huggingface\/text-generation-inference(?::[\w.-]+)?/.exec(line) ?? [""])[0] });
    for (const words of shellCommands(line)) {
      for (let k = 0; k < words.length; k++) {
        const w = words[k];
        const is = (name) => w === name || w.endsWith(`/${name}`);
        if (is("ollama") && /^(run|pull|serve|create)$/.test(words[k + 1] ?? "")) {
          const ref = words[k + 2] ? ollamaHubRef(words[k + 2]) : null;
          add({ engine: "ollama", line: at2, command: short3(words.slice(k)), ...ref ? { modelId: ref.repo } : {} });
          break;
        }
        if (is("trtllm-serve")) {
          const rest = words.slice(k + 1);
          if (rest[0] && TRTLLM_NOT_SERVE.has(rest[0])) break;
          const pos = (rest[0] === "serve" ? rest[1] : rest[0]) ?? "";
          add({ engine: "tensorrt-llm", line: at2, command: short3(words.slice(k)), ...HUB_REPO.test(pos) ? { modelId: pos } : {} });
          break;
        }
        if (is("text-generation-launcher")) {
          const j = words.findIndex((x) => x === "--model-id" || x.startsWith("--model-id="));
          const id = j < 0 ? "" : words[j].includes("=") ? words[j].split("=")[1] : words[j + 1] ?? "";
          add({ engine: "tgi", line: at2, command: short3(words.slice(k)), ...HUB_REPO.test(id) ? { modelId: id } : {} });
          break;
        }
        if (is("llama-server")) {
          const j = words.findIndex((x) => x === "-hf" || x === "--hf-repo");
          const id = j < 0 ? "" : (words[j + 1] ?? "").split(":")[0];
          add({ engine: "llama.cpp", line: at2, command: short3(words.slice(k)), ...HUB_REPO.test(id) ? { modelId: id } : {} });
          break;
        }
      }
    }
  }
  return out;
}
function notModelledNotes(launches) {
  return launches.map((l) => {
    const where2 = `${l.file}:${l.line}`;
    const scanned = l.modelId ? ` ${l.modelId} itself was scanned (its pin, upstream changes, and, where it is pinned, the chat template at the pin against main).` : "";
    const cmd = `\`${l.command.length > 80 ? `${l.command.slice(0, 77)}...` : l.command}\``;
    switch (l.engine) {
      case "ollama":
        return `Whether the Ollama launch ${cmd} (${where2}) fits the GPU, and the prompt Ollama renders: Ollama is not modelled (it runs the GGUF through llama.cpp and renders its own Go template).${scanned}`;
      case "tensorrt-llm":
        return `Whether ${cmd} (${where2}) starts and fits: TensorRT-LLM's memory, parallel layout and prompt rendering are not modelled.${scanned}`;
      case "nim":
        return `Whether the NIM container ${cmd} (${where2}) starts and fits: NIM's engine selection and memory are not modelled.${l.modelId ? scanned : " The model inside a model-specific NIM image comes from NGC, not the Hub, and is not read."}`;
      case "tgi":
        return `Whether the ${ENGINE_LABEL.tgi} launch ${cmd} (${where2}) starts and fits: TGI is not modelled (its repository is archived).${scanned}`;
      case "llama.cpp":
        return `Whether ${cmd} (${where2}) starts and fits: the gate does not run llama.cpp launches yet; \`neurarch serve-check --cmd "..."\` checks one by hand.${scanned}`;
    }
  });
}
function acceleratorsIn(text2) {
  const sky = /^\s*accelerators\s*:\s*\{?\s*["']?([A-Za-z][\w-]*)["']?\s*:\s*(\d+)/m.exec(text2);
  if (sky) return { card: sky[1], count: Number(sky[2]) };
  const k8s = /nvidia\.com\/gpu["']?\s*:\s*["']?(\d+)/.exec(text2);
  return k8s ? { count: Number(k8s[1]) } : {};
}
function gateVerdict(c, opts = {}) {
  const blocking = [];
  if (c.scan.high) blocking.push(`${c.scan.high} high scan finding${c.scan.high === 1 ? "" : "s"}`);
  if (c.serve.block) blocking.push(`${c.serve.block} launch blocker${c.serve.block === 1 ? "" : "s"}`);
  if (c.evalFailed) blocking.push(`${c.evalFailed} eval${c.evalFailed === 1 ? "" : "s"} failed`);
  if (blocking.length) return { verdict: "refuse", exit: 1, because: blocking };
  const toRead = [];
  if (c.scan.medium) toRead.push(`${c.scan.medium} medium scan finding${c.scan.medium === 1 ? "" : "s"}`);
  if (c.serve.warn) toRead.push(`${c.serve.warn} launch warning${c.serve.warn === 1 ? "" : "s"}`);
  if (c.promptDiffers) toRead.push(`${c.promptDiffers} prompt${c.promptDiffers === 1 ? "" : "s"} rendered differently from the reference`);
  if (c.unread) toRead.push(`${c.unread} check${c.unread === 1 ? "" : "s"} could not be read`);
  if (toRead.length) return { verdict: "review", exit: opts.strict ? 1 : 0, because: toRead };
  return { verdict: "admit", exit: 0, because: [] };
}
var GATE_RECORD_SCHEMA = "https://www.neurarch.com/schema/gate-record-v1.json";
var GATE_OVERRIDE_REASON_MAX = 300;
function overrideReasonError(reason) {
  const r = (reason ?? "").trim();
  if (!r) return 'an override needs a reason: --override "<why this goes live anyway>"';
  if (r.length > GATE_OVERRIDE_REASON_MAX) return `the override reason is ${r.length} characters; keep it to ${GATE_OVERRIDE_REASON_MAX}`;
  return null;
}
function overrideBy(env, gitEmail) {
  const pick = (v) => typeof v === "string" && v.trim() ? v.trim() : null;
  return pick(env.GITHUB_ACTOR) ?? pick(env.GITLAB_USER_LOGIN) ?? pick(gitEmail) ?? pick(env.USER) ?? pick(env.USERNAME) ?? null;
}
function withOverride(rec, o) {
  if (rec.verdict === "admit") return rec;
  return { ...rec, override: { by: o.by, reason: o.reason.trim(), at: o.at } };
}
function gateProcessExit(rec) {
  return rec.override ? 0 : rec.exit;
}
function buildGateRecord(input) {
  const { version, strict, ...rest } = input;
  const v = gateVerdict(rest.counts, { strict });
  return { $schema: GATE_RECORD_SCHEMA, tool: { name: "neurarch", version }, ...v, ...rest };
}
function gateSubjectFromEnv(env) {
  if (env.GITHUB_ACTIONS === "true" || env.GITHUB_SHA) {
    const repo = env.GITHUB_REPOSITORY ?? null;
    return {
      repo,
      commit: env.GITHUB_SHA ?? null,
      ref: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || null,
      by: env.GITHUB_ACTOR ?? null,
      runUrl: repo && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : null
    };
  }
  if (env.GITLAB_CI === "true") {
    return { repo: env.CI_PROJECT_PATH ?? null, commit: env.CI_COMMIT_SHA ?? null, ref: env.CI_COMMIT_REF_NAME ?? null, by: env.GITLAB_USER_LOGIN ?? null, runUrl: env.CI_JOB_URL ?? null };
  }
  return {};
}
function resolveGateSubject(given, env, git) {
  const ci = gateSubjectFromEnv(env);
  const pick = (a, b) => a != null && a !== "" ? a : b != null && b !== "" ? b : null;
  const commit = pick(given.commit, ci.commit) ?? git?.commit?.() ?? null;
  const ref = pick(given.ref, ci.ref) ?? (given.commit || ci.commit ? null : git?.ref?.() ?? null);
  return { repo: pick(given.repo, ci.repo), commit, ref, by: pick(given.by, ci.by), runUrl: pick(given.runUrl, ci.runUrl) };
}
function gateLedgerRow(rec, subject = {}) {
  return {
    kind: "gate",
    at: rec.at,
    ran_at: rec.at,
    tool: rec.tool,
    subject: { repo: subject.repo ?? null, commit: subject.commit ?? null, ref: subject.ref ?? null, by: subject.by ?? null, run_url: subject.runUrl ?? null },
    verdict: rec.verdict,
    exit: rec.exit,
    because: rec.because,
    counts: { scan: rec.counts.scan, serve: rec.counts.serve, prompt_differs: rec.counts.promptDiffers, unread: rec.counts.unread, ...rec.counts.evalFailed != null ? { eval_failed: rec.counts.evalFailed } : {} },
    models: rec.models.map((m) => ({ id: m.id, pinned: m.pinned, resolved_to: m.resolvedTo, adapter_of: m.adapterOf ?? null })),
    launches: rec.launches.map((l) => ({
      file: l.file,
      model: l.model ?? null,
      engine: l.engine,
      engine_version: l.engineVersion,
      engine_version_assumed: !!l.engineVersionAssumed,
      card: l.card,
      gpus: l.gpus,
      rules: l.findings.map((f) => f.rule),
      ...l.tp !== void 0 ? {
        revision: l.revision ?? null,
        tp: l.tp ?? null,
        pp: l.pp ?? null,
        max_model_len: l.maxModelLen ?? null,
        blocked: !!l.blocked,
        predicted: l.predicted ? { kv_tokens: l.predicted.kvTokens, kv_blocks: l.predicted.kvBlocks, max_concurrency: l.predicted.maxConcurrency } : null
      } : {}
    })),
    prompts: rec.prompts.map((p) => ({ id: p.id, engine: p.engine, verdict: p.verdict, at: p.at ?? null, template_sha256: p.templateSha256 ?? null })),
    ...rec.evals ? { evals: rec.evals.map((e) => ({ command_sha256: e.commandSha256, exit: e.exit, duration_ms: e.durationMs, output_sha256: e.outputSha256, timed_out: !!e.timedOut })) } : {},
    not_checked: rec.notChecked,
    ...rec.override ? { override: { by: rec.override.by, reason: rec.override.reason, at: rec.override.at } } : {}
  };
}
var GATE_BOM_PROPERTIES = {
  "neurarch:gate:verdict": "admit, review or refuse: the release decision for the change this BOM describes.",
  "neurarch:gate:because": "One reason the verdict is what it is (repeated).",
  "neurarch:gate:not_checked": "One thing the gate set out to check and did not, with why (repeated).",
  "neurarch:gate:launch": "A serving launch that was checked: file, engine and release, card and count (repeated).",
  "neurarch:gate:template_sha256": "model@revision=sha256 of the chat template the engine will render (repeated).",
  "neurarch:gate:eval": "A team eval that ran: exit code, sha256 of the command, sha256 of its output (repeated).",
  "neurarch:gate:override": "Who let the change through although the verdict was not admit, when, and why. The verdict property keeps the gate's own verdict."
};
function gateBom(bom, rec) {
  const p = (name, value) => ({ name, value });
  const props = [
    p("neurarch:gate:verdict", rec.verdict),
    ...rec.because.map((b) => p("neurarch:gate:because", b)),
    ...rec.notChecked.map((n) => p("neurarch:gate:not_checked", n)),
    ...rec.launches.map((l) => p("neurarch:gate:launch", `${l.file}: ${l.engineVersion && l.engineVersion.toLowerCase().startsWith(l.engine.toLowerCase()) ? l.engineVersion : `${l.engine}${l.engineVersion ? ` ${l.engineVersion}` : ""}`} on ${l.card ? `${l.gpus ?? 1} x ${l.card}` : "no card"}`)),
    ...rec.prompts.filter((x) => x.templateSha256).map((x) => p("neurarch:gate:template_sha256", `${x.id}@${x.at ?? "main"}=${x.templateSha256}`)),
    ...(rec.evals ?? []).map((e) => p("neurarch:gate:eval", `exit ${e.exit ?? "none"}${e.timedOut ? " (timed out)" : ""}; command ${e.commandSha256}; output ${e.outputSha256}`)),
    ...rec.override ? [p("neurarch:gate:override", `by ${rec.override.by ?? "nobody recorded"} at ${rec.override.at}: ${rec.override.reason}`)] : []
  ];
  return { ...bom, metadata: { ...bom.metadata, properties: [...bom.metadata.properties, ...props] } };
}

// selfhost/ledgerExport.mjs
var LEDGER_CSV_COLUMNS = ["received_at", "kind", "verdict", "override_by", "override_reason", "repo", "commit", "ref", "by", "run_url", "models", "launches", "because"];
var LEDGER_EXPORT_CAP = 1e4;
var DAY = /^\d{4}-\d{2}-\d{2}$/;
var validDay = (d) => DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00.000Z`)) && (/* @__PURE__ */ new Date(`${d}T00:00:00.000Z`)).toISOString().slice(0, 10) === d;
function parseLedgerRange({ since, until } = {}) {
  const s2 = since == null || since === "" ? null : String(since);
  const u = until == null || until === "" ? null : String(until);
  if (s2 != null && !validDay(s2)) return { error: `since must be a date as YYYY-MM-DD (got ${s2.slice(0, 40)}).` };
  if (u != null && !validDay(u)) return { error: `until must be a date as YYYY-MM-DD (got ${u.slice(0, 40)}).` };
  if (s2 != null && u != null && s2 > u) return { error: `since (${s2}) is after until (${u}).` };
  const before = u == null ? null : new Date(Date.parse(`${u}T00:00:00.000Z`) + 864e5).toISOString();
  return { since: s2, until: u, from: s2 == null ? null : `${s2}T00:00:00.000Z`, before };
}
var entryOf = (e) => {
  if (e && typeof e === "object" && e.row && typeof e.row === "object" && !Array.isArray(e.row)) {
    return { receivedAt: typeof e.received_at === "string" ? e.received_at : typeof e.row.at === "string" ? e.row.at : null, row: e.row };
  }
  const row = e && typeof e === "object" ? e : {};
  return { receivedAt: typeof row.at === "string" ? row.at : null, row };
};
function inLedgerRange(entry, range) {
  const { receivedAt } = entryOf(entry);
  if (!range || range.from == null && range.before == null) return true;
  const t = Date.parse(receivedAt ?? "");
  if (Number.isNaN(t)) return false;
  if (range.from != null && t < Date.parse(range.from)) return false;
  if (range.before != null && t >= Date.parse(range.before)) return false;
  return true;
}
var s = (v) => v == null ? "" : String(v);
var join = (xs) => xs.filter((x) => x != null && x !== "").join("; ");
function ledgerCsvRecord(entry) {
  const { receivedAt, row } = entryOf(entry);
  const kind = s(row.kind ?? entry?.kind);
  const sub = row.subject && typeof row.subject === "object" ? row.subject : {};
  const ov = row.override && typeof row.override === "object" ? row.override : null;
  const out = Object.fromEntries(LEDGER_CSV_COLUMNS.map((c) => [c, ""]));
  out.received_at = s(receivedAt);
  out.kind = kind;
  out.verdict = s(row.verdict ?? row.decision ?? row.result ?? entry?.verdict);
  out.override_by = s(ov?.by);
  out.override_reason = s(ov?.reason ?? ov?.how);
  if (kind === "gate") {
    out.repo = s(sub.repo);
    out.commit = s(sub.commit);
    out.ref = s(sub.ref);
    out.by = s(sub.by);
    out.run_url = s(sub.run_url);
    out.models = join((Array.isArray(row.models) ? row.models : []).map((m) => m?.id ? `${m.id}@${m.pinned ?? "unpinned"}` : null));
    out.launches = join((Array.isArray(row.launches) ? row.launches : []).map((l) => {
      if (!l || typeof l !== "object") return null;
      const engine = l.engine_version ? String(l.engine_version).toLowerCase().startsWith(String(l.engine ?? "").toLowerCase()) ? l.engine_version : `${l.engine ?? ""} ${l.engine_version}` : s(l.engine);
      return `${l.file ?? ""}: ${engine} on ${l.card ? `${l.gpus ?? 1} x ${l.card}` : "no card"}`.trim();
    }));
    out.because = join(Array.isArray(row.because) ? row.because : []);
  } else if (kind === "submit") {
    out.models = s(row.model);
    out.launches = join((Array.isArray(row.requests) ? row.requests : []).map((r) => r?.card ? `${r.count ?? 1} x ${r.card}: ${r.action ?? ""}${r.rule ? ` (${r.rule})` : ""}` : null));
    out.because = s(row.not_judged);
  } else if (kind === "admission") {
    out.models = join((Array.isArray(row.containers) ? row.containers : []).map((c) => c?.model ? `${c.model}@${c.pinned ? c.revision : "unpinned"}` : null));
    out.launches = row.workload ? `${row.workload.namespace ?? "default"}/${row.workload.kind ?? ""}/${row.workload.name ?? ""}` : "";
    out.because = join(Array.isArray(row.rules) ? row.rules : []);
  } else if (kind === "outcome") {
    out.launches = row.workload ? `${row.workload.namespace ?? "default"}/${row.workload.name ?? ""}` : "";
    if (row.launch?.model) out.models = s(`${row.launch.model}@${row.launch.pinned ? row.launch.revision : "unpinned"}`);
    if (row.benchmark) out.because = s(`${row.source ?? row.benchmark.tool}: ${row.benchmark.requests?.successful ?? 0} successful, ${row.benchmark.requests?.errored ?? 0} errored`);
  }
  return out;
}
function csvCell(v) {
  let x = s(v);
  if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`;
  return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}
function ledgerCsv(entries) {
  const lines = [LEDGER_CSV_COLUMNS.join(",")];
  for (const e of entries ?? []) {
    const r = ledgerCsvRecord(e);
    lines.push(LEDGER_CSV_COLUMNS.map((c) => csvCell(r[c])).join(","));
  }
  return `${lines.join("\r\n")}\r
`;
}
function ledgerExportJson(entries, { since = null, until = null, exportedAt, source = null, truncated = false } = {}) {
  const rows = (entries ?? []).map((e) => entryOf(e).row);
  return { exported_at: exportedAt ?? null, source, range: { since, until }, count: rows.length, truncated: !!truncated, rows };
}
var oneLine = (x) => s(x).replace(/\s+/g, " ").trim();
function auditPackReadme(entries, { since = null, until = null, exportedAt, source = null, tool = "neurarch", truncated = false } = {}) {
  const list = (entries ?? []).map(entryOf);
  const times = list.map((e) => e.receivedAt).filter(Boolean).sort();
  const byKind = {};
  for (const e of list) byKind[e.row.kind ?? "unknown"] = (byKind[e.row.kind ?? "unknown"] ?? 0) + 1;
  const gates = list.filter((e) => e.row.kind === "gate");
  const verdicts = ["admit", "review", "refuse"].map((v) => {
    const runs = gates.filter((g) => g.row.verdict === v);
    return { v, runs: runs.length, overridden: runs.filter((g) => g.row.override).length };
  });
  const overrides = list.filter((e) => e.row.override && typeof e.row.override === "object");
  const L = [];
  L.push("# Admission record export", "");
  L.push(`Range: ${since ?? "the first record"} to ${until ?? "the last record"} (UTC days, both inclusive).`);
  if (source) L.push(`Source: ${source}.`);
  L.push(`Exported: ${exportedAt ?? "time not recorded"}, by ${tool}.`);
  L.push(`Records: ${list.length}${times.length ? `, received from ${times[0]} to ${times[times.length - 1]}` : ""}.`);
  if (truncated) L.push(`The range held more records than one export returns; this pack has the first ${list.length}. Export a narrower range for the rest.`);
  L.push("");
  L.push("This is the record of each release decision as the gate wrote it: who, when, and what was checked. Nothing in it is recomputed here.", "");
  L.push("## Records by kind", "");
  if (!list.length) L.push("No records in this range.");
  for (const [k, n] of Object.entries(byKind).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) L.push(`- ${k}: ${n}`);
  L.push("", "## Gate runs by verdict", "");
  L.push("| verdict | runs | of which overridden |", "| --- | --- | --- |");
  for (const x of verdicts) L.push(`| ${x.v} | ${x.runs} | ${x.overridden} |`);
  L.push("", "An overridden run keeps the verdict the gate gave it. The override records who let it through anyway and why.", "");
  L.push("## Overrides", "");
  if (!overrides.length) L.push("None in this range.");
  for (const e of overrides) {
    const r = e.row;
    const o = r.override;
    const sub = r.subject ?? {};
    const where2 = r.kind === "gate" ? `${sub.repo ?? "no repository recorded"}${sub.commit ? `@${String(sub.commit).slice(0, 12)}` : ""}${sub.ref ? ` (${sub.ref})` : ""}` : r.kind === "submit" ? `${r.source ?? "submit"}${r.cluster ? ` ${r.cluster}` : ""}: ${r.model ?? "model not named"}` : r.workload ? `${r.workload.namespace ?? "default"}/${r.workload.name ?? ""}` : r.kind;
    const verdict = r.verdict ?? r.decision ?? "not recorded";
    const why = o.reason ? oneLine(o.reason) : o.how ? oneLine(o.how) : "no reason recorded";
    const because = Array.isArray(r.because) && r.because.length ? ` (${r.because.map(oneLine).join("; ")})` : "";
    L.push(`- ${o.at ?? e.receivedAt ?? "time not recorded"}: ${r.kind} on ${oneLine(where2)}, verdict ${verdict}${because}. Overridden by ${o.by ? oneLine(o.by) : "nobody recorded"}: ${why}.${sub.run_url ? ` Run: ${sub.run_url}` : ""}`);
  }
  L.push("", "## Files", "");
  L.push("- `records.json`: every record in the range, as stored, with the range and the export time.");
  L.push(`- \`records.csv\`: one line per record, columns ${LEDGER_CSV_COLUMNS.join(", ")}. For a submit, \`launches\` lists the GPU requests; for an admission or an outcome it names the workload. A cell that starts with = + - or @ is prefixed with a single quote so a spreadsheet shows it as text.`);
  L.push("- Line format: https://www.neurarch.com/schema/admission-ledger-v1.json", "");
  return L.join("\n");
}
function auditPack(entries, meta = {}) {
  return {
    "records.json": `${JSON.stringify(ledgerExportJson(entries, meta), null, 2)}
`,
    "records.csv": ledgerCsv(entries),
    "README.md": auditPackReadme(entries, meta)
  };
}

// selfhost/ledgerOutcome.mjs
var LEDGER_RESULTS = ["started", "completed", "oom", "failed"];
var BENCHMARK_TOOLS = ["guidellm"];
var MAX_STR = 253;
var MAX_RUNS = 50;
var str = (v, n = MAX_STR) => typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null;
var num = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
var posInt = (v) => Number.isInteger(v) && v >= 1 ? v : null;
var count = (v) => Number.isInteger(v) && v >= 0 ? v : 0;
var round = (v, d = 3) => v == null ? null : Math.round(v * 10 ** d) / 10 ** d;
var COMMIT = /^[0-9a-f]{40}$/;
var obj = (v) => v && typeof v === "object" && !Array.isArray(v) ? v : null;
var pcts = (v) => {
  const o = obj(v);
  if (!o) return null;
  const out = { mean: num(o.mean), p50: num(o.p50), p90: num(o.p90), p95: num(o.p95), p99: num(o.p99) };
  return Object.values(out).some((x) => x != null) ? out : null;
};
function launchOf2(l) {
  return {
    model: str(l.model, 200),
    revision: str(l.revision, 80),
    pinned: COMMIT.test(String(l.revision ?? "")),
    engine: str(l.engine, 20),
    engine_version: str(l.engine_version, 40),
    tp: posInt(l.tp),
    pp: posInt(l.pp),
    dp: posInt(l.dp),
    max_model_len: posInt(l.max_model_len),
    dtype: str(l.dtype, 40),
    quantization: str(l.quantization, 40),
    kv_cache_dtype: str(l.kv_cache_dtype, 40),
    gpu_memory_utilization: num(l.gpu_memory_utilization),
    block_size: posInt(l.block_size),
    max_num_seqs: posInt(l.max_num_seqs),
    gpu: str(l.gpu, 40),
    file: str(l.file, 300)
  };
}
function benchmarkOf(b) {
  const rq = obj(b.requests) ?? {};
  return {
    tool: b.tool,
    tool_version: str(b.tool_version, 40),
    report_version: posInt(b.report_version),
    server_config: str(b.server_config, 200),
    requests: { successful: count(rq.successful), errored: count(rq.errored), incomplete: count(rq.incomplete) },
    error_rate: num(b.error_rate),
    peak_output_tokens_per_second: num(b.peak_output_tokens_per_second),
    preemptions: num(b.preemptions),
    kv_cache_usage_max: num(b.kv_cache_usage_max),
    runs: (Array.isArray(b.runs) ? b.runs.slice(0, MAX_RUNS) : []).filter(obj).map((r) => {
      const q = obj(r.requests) ?? {};
      return {
        strategy: str(r.strategy, 40),
        rate: num(r.rate),
        duration_s: num(r.duration_s),
        requests: { successful: count(q.successful), errored: count(q.errored), incomplete: count(q.incomplete) },
        requests_per_second: num(r.requests_per_second),
        output_tokens_per_second: num(r.output_tokens_per_second),
        ttft_ms: pcts(r.ttft_ms),
        itl_ms: pcts(r.itl_ms),
        preemptions: num(r.preemptions),
        kv_cache_usage_max: num(r.kv_cache_usage_max)
      };
    })
  };
}
function outcomeRow(body, at2) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Body must be a JSON object." };
  const launch = body.launch == null ? null : obj(body.launch);
  if (body.launch != null && !launch) return { error: "launch must be an object: what the server reported it was running." };
  const w = body.workload && typeof body.workload === "object" ? body.workload : {};
  const namespace = str(w.namespace) ?? "default";
  const name = str(w.name);
  if (!name && !launch) return { error: "workload.name is required: the name of the Job, Deployment or other object the webhook admitted." };
  if (launch && !str(launch.model, 200)) return { error: "launch.model is required: the model the server reported it was serving." };
  const result = str(body.result, 20);
  if (!LEDGER_RESULTS.includes(result)) return { error: `result must be one of ${LEDGER_RESULTS.join(", ")}.` };
  const m = body.measured && typeof body.measured === "object" ? body.measured : {};
  const measured = {
    peak_gb: num(m.peak_gb),
    kv_tokens: num(m.kv_tokens),
    max_concurrency: num(m.max_concurrency),
    ...launch ? { kv_blocks: num(m.kv_blocks) } : {}
  };
  for (const [k, v] of Object.entries(m)) {
    if (k in measured && v != null && measured[k] == null) return { error: `measured.${k} must be a non-negative number.` };
  }
  const weightsDigest = body.weights_digest == null ? null : str(body.weights_digest, 64)?.toLowerCase() ?? "";
  if (weightsDigest != null && !/^[0-9a-f]{64}$/.test(weightsDigest)) return { error: "weights_digest must be the 64-hex digest `neurarch weights-diff` prints." };
  let benchmark = null;
  if (body.benchmark != null) {
    const b = obj(body.benchmark);
    if (!b) return { error: "benchmark must be an object." };
    if (!BENCHMARK_TOOLS.includes(b.tool)) return { error: `benchmark.tool must be one of ${BENCHMARK_TOOLS.join(", ")}.` };
    if (!launch) return { error: "a benchmark outcome needs launch: what the server reported it was running, so the measurement can be joined to the prediction for that launch." };
    benchmark = benchmarkOf(b);
  }
  return {
    kind: "outcome",
    at: at2,
    workload: name ? { namespace, kind: str(w.kind), name } : null,
    container: str(body.container),
    result,
    measured,
    weights_digest: weightsDigest,
    source: str(body.source, 200),
    ...launch ? { launch: launchOf2(launch) } : {},
    ...benchmark ? { benchmark } : {}
  };
}
var lc = (v) => typeof v === "string" ? v.toLowerCase() : v;
var release = (v) => typeof v === "string" ? v.replace(/^[A-Za-z]+ /, "").replace(/^v/, "") : null;
var short = (rev) => rev ? String(rev).slice(0, 12) : "no revision";
function benchmarkJoin(rows, outcome) {
  const L = outcome?.launch;
  if (!L?.model) return { status: "unjoined", reason: "The outcome names no launch." };
  if (L.engine !== "vllm") return { status: "unjoined", reason: "The report did not say which engine served it (no vllm_server_info collector), so the server's commit, tp, pp and max-model-len are unknown and no prediction can be matched to it." };
  if (!L.revision) return { status: "unjoined", reason: `The server reported no revision for ${L.model}: it loaded whatever the default branch pointed to, so which bytes ran cannot be told and no prediction is matched to it.` };
  if (!L.pinned) return { status: "unjoined", reason: `The server loaded ${L.model} at revision "${L.revision}", a branch or tag, not a commit: it moves, so no prediction is matched to it.` };
  if (L.tp == null || L.pp == null || L.max_model_len == null) return { status: "unjoined", reason: "The server's configuration did not state tp, pp and max-model-len, so the launch cannot be identified." };
  const t = Date.parse(outcome.at);
  const before = (r) => !Number.isFinite(t) || !Number.isFinite(Date.parse(r?.at)) || Date.parse(r.at) <= t;
  const wantWorkload = outcome.workload?.name ? `${outcome.workload.namespace ?? "default"}/${outcome.workload.name}` : null;
  const sites = /* @__PURE__ */ new Map();
  let sameModelCommit = 0;
  let legacy = 0;
  const differs = /* @__PURE__ */ new Set();
  const consider = (site, cand) => {
    if (cand.model !== L.model || cand.revision !== L.revision) return;
    sameModelCommit++;
    if (cand.tp === void 0) {
      legacy++;
      return;
    }
    if (cand.engine !== "vllm") {
      differs.add("engine");
      return;
    }
    if (cand.tp !== L.tp) {
      differs.add("tp");
      return;
    }
    if (cand.pp !== L.pp) {
      differs.add("pp");
      return;
    }
    if (cand.max_model_len !== L.max_model_len) {
      differs.add("max-model-len");
      return;
    }
    if (L.engine_version && cand.engine_version && !cand.engine_version_assumed && release(cand.engine_version) !== release(L.engine_version)) {
      differs.add("engine release");
      return;
    }
    if (L.gpu && cand.card && lc(cand.card) !== lc(L.gpu)) {
      differs.add("card");
      return;
    }
    sites.set(site, cand);
  };
  for (const r of rows ?? []) {
    if (!before(r)) continue;
    if (r?.kind === "admission" && !L.file && Array.isArray(r.containers)) {
      const key = `${r.workload?.namespace ?? "default"}/${r.workload?.name ?? ""}`;
      if (wantWorkload && key !== wantWorkload) continue;
      for (const c of r.containers) {
        if (!c?.pinned || c.not_judged) continue;
        consider(`admission ${key}${c.container ? ` ${c.container}` : ""}`, {
          kind: "admission",
          at: r.at,
          site: key,
          container: c.container ?? null,
          model: c.model,
          revision: c.revision,
          engine: c.engine,
          engine_version: c.engine_version,
          engine_version_assumed: false,
          card: c.gpu ?? null,
          tp: c.tp,
          pp: c.pp,
          max_model_len: c.max_model_len,
          predicted: c.predicted ?? null,
          predicts_start: r.verdict === "allow" || r.verdict === "warn" ? true : r.verdict === "refuse" ? false : null,
          verdict: r.verdict
        });
      }
    } else if (r?.kind === "gate" && !wantWorkload && Array.isArray(r.launches)) {
      for (const l of r.launches) {
        if (L.file && l?.file !== L.file) continue;
        const key = `${r.subject?.repo ?? "no repository recorded"}:${l?.file ?? ""}`;
        consider(`gate ${key}`, {
          kind: "gate",
          at: r.at,
          site: key,
          container: null,
          model: l?.model,
          revision: l?.revision,
          engine: l?.engine,
          engine_version: l?.engine_version,
          engine_version_assumed: !!l?.engine_version_assumed,
          card: l?.card ?? null,
          tp: l?.tp,
          pp: l?.pp,
          max_model_len: l?.max_model_len,
          predicted: l?.predicted ?? null,
          predicts_start: typeof l?.blocked === "boolean" ? !l.blocked : null,
          verdict: r.verdict
        });
      }
    }
  }
  const id = `${L.model}@${short(L.revision)} (tp ${L.tp}, pp ${L.pp}, max-model-len ${L.max_model_len})`;
  const scope = wantWorkload ? ` for workload ${wantWorkload}` : L.file ? ` in launch file ${L.file}` : "";
  if (!sites.size) {
    let reason = `No prediction before this outcome names ${id}${scope}.`;
    if (sameModelCommit) {
      const bits = [];
      if (differs.size) bits.push(`differ in ${[...differs].join(", ")}`);
      if (legacy) bits.push(`${legacy} were recorded before predictions carried tp, pp and max-model-len`);
      reason += ` ${sameModelCommit} prediction${sameModelCommit === 1 ? "" : "s"} name the same model and commit but ${bits.join("; ")}, so ${sameModelCommit === 1 ? "it is" : "they are"} a different launch.`;
    }
    return { status: "unjoined", reason };
  }
  if (sites.size > 1) {
    const names = [...sites.keys()];
    return { status: "unjoined", reason: `${sites.size} launches match ${id} exactly (${names.slice(0, 4).join("; ")}${names.length > 4 ? "; ..." : ""}); which one was measured is not guessed. Name it: --workload namespace/name for an admitted workload, or --file <launch file> for a gate run.` };
  }
  const to = [...sites.values()][0];
  const notes = [];
  const comparisons = [];
  const pk = to.predicted?.kv_blocks;
  const mk = outcome.measured?.kv_blocks;
  if (pk != null && mk != null && pk > 0) {
    if (to.card && L.gpu) comparisons.push({ quantity: "kv_blocks", predicted: pk, measured: mk, miss: round((mk - pk) / pk) });
    else notes.push(to.card ? `KV blocks not compared: the report does not name the GPU, and the prediction was for ${to.card}. Pass --gpu ${to.card} if that is the card it ran on.` : "KV blocks not compared: the prediction was made with no card.");
  }
  return {
    status: "joined",
    to: { kind: to.kind, at: to.at, site: to.site, container: to.container, verdict: to.verdict, predicts_start: to.predicts_start, card: to.card },
    comparisons,
    notes
  };
}

// src/utils/policy/guidellm.ts
var GUIDELLM_REPORT_VERSIONS = [2];
var obj2 = (v) => v && typeof v === "object" && !Array.isArray(v) ? v : null;
var at = (v, ...path) => path.reduce((o, k) => obj2(o)?.[k], v);
var num2 = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
var int3 = (v) => Number.isInteger(v) && v >= 1 ? v : null;
var text = (v) => typeof v === "string" && v.trim() && v !== "[REDACTED]" ? v.trim() : null;
var round2 = (v, d = 3) => v == null ? null : Math.round(v * 10 ** d) / 10 ** d;
function launchFrom(cfg) {
  const dp = int3(at(cfg, "parallel_config", "data_parallel_size")) ?? 1;
  const blocks = int3(at(cfg, "cache_config", "num_gpu_blocks"));
  return {
    model: text(at(cfg, "model_config", "model")),
    revision: text(at(cfg, "model_config", "revision")),
    tp: int3(at(cfg, "parallel_config", "tensor_parallel_size")) ?? 1,
    pp: int3(at(cfg, "parallel_config", "pipeline_parallel_size")) ?? 1,
    dp,
    max_model_len: int3(at(cfg, "model_config", "max_model_len")),
    dtype: text(at(cfg, "model_config", "dtype")),
    quantization: text(at(cfg, "model_config", "quantization")),
    kv_cache_dtype: text(at(cfg, "cache_config", "cache_dtype")),
    gpu_memory_utilization: num2(at(cfg, "cache_config", "gpu_memory_utilization")),
    block_size: int3(at(cfg, "cache_config", "block_size")),
    max_num_seqs: int3(at(cfg, "scheduler_config", "max_num_seqs")),
    // vLLM's core client sums num_gpu_blocks over data parallel engines; the prediction is per engine.
    kv_blocks: blocks != null && blocks % dp === 0 ? blocks / dp : null
  };
}
var IDENTITY = ["model", "revision", "tp", "pp", "dp", "max_model_len", "dtype", "quantization", "kv_cache_dtype", "block_size"];
var series = (c, group, name) => {
  const s2 = at(c, group, name);
  return Array.isArray(s2) ? s2.map(obj2).filter((x) => !!x) : [];
};
var maxOf = (xs) => {
  const v = xs.filter((x) => x != null);
  return v.length ? Math.max(...v) : null;
};
var sumOf = (xs) => {
  const v = xs.filter((x) => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
};
function dist(summary) {
  const d = obj2(at(summary, "successful"));
  if (!d) return null;
  const p = obj2(d.percentiles) ?? {};
  const out = { mean: round2(num2(d.mean)), p50: round2(num2(p.p50)), p90: round2(num2(p.p90)), p95: round2(num2(p.p95)), p99: round2(num2(p.p99)) };
  return Object.values(out).some((x) => x != null) ? out : null;
}
function guidellmOutcome(report, opts = {}) {
  const r = obj2(report);
  const meta = obj2(r?.metadata);
  if (!r || !meta || !("version" in meta)) return { error: "This is not a GuideLLM benchmark report: it has no metadata.version. Pass the JSON GuideLLM writes with --output-path (benchmarks.json)." };
  const version = meta.version;
  if (!GUIDELLM_REPORT_VERSIONS.includes(version)) {
    return { error: `GuideLLM report schema version ${JSON.stringify(version)} is not one this reader knows (it reads version ${GUIDELLM_REPORT_VERSIONS.join(", ")}). Nothing was recorded: a field read under the wrong schema would be a wrong measurement. Update neurarch, or open an issue with the report's guidellm_version (${text(meta.guidellm_version) ?? "not stated"}).` };
  }
  const benches = Array.isArray(r.benchmarks) ? r.benchmarks.map(obj2).filter((b) => !!b) : [];
  if (!benches.length) return { error: "The report holds no benchmarks: GuideLLM wrote it before any run finished, so there is nothing measured to record." };
  const notes = [];
  const servers = [];
  const errors = /* @__PURE__ */ new Set();
  let infoCollectors = 0;
  const runs = benches.map((b) => {
    const cols = Array.isArray(b.collectors) ? b.collectors.map(obj2).filter((c) => !!c) : [];
    for (const c of cols.filter((c2) => c2.kind === "vllm_server_info")) {
      infoCollectors++;
      const cfg = obj2(c.vllm_config);
      if (cfg) servers.push(launchFrom(cfg));
      else errors.add(text(c.error) ?? "no vllm_config");
    }
    const prom = cols.filter((c) => c.kind === "prometheus" && !c.error);
    const m = obj2(b.metrics) ?? {};
    const totals = obj2(m.request_totals) ?? {};
    const strategy = obj2(at(b, "config", "strategy")) ?? {};
    const start = num2(at(b, "scheduler_metrics", "measure_start_time"));
    const end = num2(at(b, "scheduler_metrics", "measure_end_time"));
    return {
      strategy: text(strategy.type_),
      rate: num2(strategy.rate) ?? num2(strategy.streams) ?? null,
      duration_s: round2(num2(b.duration) ?? (start != null && end != null && end >= start ? end - start : null)),
      requests: { successful: num2(totals.successful) ?? 0, errored: num2(totals.errored) ?? 0, incomplete: num2(totals.incomplete) ?? 0 },
      requests_per_second: round2(num2(at(m, "requests_per_second", "successful", "mean"))),
      output_tokens_per_second: round2(num2(at(m, "output_tokens_per_second", "successful", "mean"))),
      ttft_ms: dist(m.time_to_first_token_ms),
      itl_ms: dist(m.inter_token_latency_ms),
      preemptions: sumOf(prom.flatMap((c) => series(c, "counters", "vllm:num_preemptions").map((s2) => num2(s2.increase)))),
      kv_cache_usage_max: round2(maxOf(prom.flatMap((c) => [...series(c, "gauges", "vllm:kv_cache_usage_perc"), ...series(c, "gauges", "vllm:gpu_cache_usage_perc")].map((s2) => num2(at(s2, "summary", "max")))))),
      // dcgm-exporter reports framebuffer used in MiB.
      fb_used_mib: maxOf(prom.flatMap((c) => series(c, "gauges", "DCGM_FI_DEV_FB_USED").map((s2) => num2(at(s2, "summary", "max")))))
    };
  });
  let launch = servers[0] ?? null;
  for (const s2 of servers.slice(1)) {
    const diff = IDENTITY.filter((k) => s2[k] !== launch[k]);
    if (diff.length) {
      return { error: `The report read more than one server configuration and they disagree on ${diff.join(", ")} (${diff.map((k) => `${JSON.stringify(launch[k])} and ${JSON.stringify(s2[k])}`).join("; ")}). One report measured more than one launch, so its numbers cannot be assigned to any one of them. Benchmark each launch with its own report.` };
    }
    if (s2.kv_blocks !== launch.kv_blocks) launch = { ...launch, kv_blocks: null };
  }
  let serverConfig;
  if (launch) serverConfig = "read";
  else if (infoCollectors) {
    serverConfig = `collector error: ${[...errors].join(", ")}`.slice(0, 200);
    notes.push(`The vllm_server_info collector ran but read no configuration (${[...errors].join(", ")}), so the launch is known only by the model the client asked for, and this outcome cannot be joined to a prediction.`);
  } else {
    serverConfig = "not collected";
    notes.push("The report has no vllm_server_info collector, so the server's commit, tp, pp and max-model-len are unknown and this outcome cannot be joined to a prediction. Rerun GuideLLM with --collector kind=vllm_server_info,url=http://<server>/server_info.");
  }
  const backendModel = text(at(r, "config", "spec", "backend", "model")) ?? text(at(benches[0], "config", "backend", "model"));
  const model = launch?.model ?? backendModel;
  if (!model) return { error: "The report names no model: no vllm_server_info configuration and no backend model. Nothing was recorded, because a measurement of an unnamed model joins to nothing." };
  if (launch && !launch.revision) notes.push(`The server reported no revision for ${model}: it loaded whatever the default branch pointed to, so this outcome is recorded but not joined to a prediction.`);
  if (launch && launch.kv_blocks == null) notes.push("The server reported no KV block count (or replicas disagreed), so KV capacity is not compared.");
  const sum2 = (k) => runs.reduce((n, x) => n + x.requests[k], 0);
  const requests = { successful: sum2("successful"), errored: sum2("errored"), incomplete: sum2("incomplete") };
  const all = requests.successful + requests.errored + requests.incomplete;
  if (requests.errored) notes.push(`${requests.errored} request${requests.errored === 1 ? "" : "s"} errored. GuideLLM does not say why: a server out of memory and a client timeout both count.`);
  const fb = maxOf(runs.map((x) => x.fb_used_mib));
  const body = {
    workload: opts.workload?.name ? { namespace: opts.workload.namespace ?? "default", name: opts.workload.name, kind: opts.workload.kind ?? null } : null,
    // GuideLLM reports requests, not the server's exit: a run with no successful request is the one thing it can call a failure.
    result: requests.successful > 0 ? "completed" : "failed",
    measured: { peak_gb: fb == null ? null : round2(fb * 1024 * 1024 / 1e9), kv_tokens: null, max_concurrency: null, kv_blocks: launch?.kv_blocks ?? null },
    source: `guidellm ${text(meta.guidellm_version) ?? "version not stated"}`,
    launch: {
      model,
      revision: launch?.revision ?? null,
      engine: launch ? "vllm" : null,
      engine_version: opts.engineVersion ?? null,
      tp: launch?.tp ?? null,
      pp: launch?.pp ?? null,
      dp: launch?.dp ?? null,
      max_model_len: launch?.max_model_len ?? null,
      dtype: launch?.dtype ?? null,
      quantization: launch?.quantization ?? null,
      kv_cache_dtype: launch?.kv_cache_dtype ?? null,
      gpu_memory_utilization: launch?.gpu_memory_utilization ?? null,
      block_size: launch?.block_size ?? null,
      max_num_seqs: launch?.max_num_seqs ?? null,
      gpu: opts.gpu ?? null,
      file: opts.file ?? null
    },
    benchmark: {
      tool: "guidellm",
      tool_version: text(meta.guidellm_version),
      report_version: version,
      server_config: serverConfig,
      requests,
      error_rate: all ? round2(requests.errored / all, 4) : null,
      peak_output_tokens_per_second: maxOf(runs.map((x) => x.output_tokens_per_second)),
      preemptions: sumOf(runs.map((x) => x.preemptions)),
      kv_cache_usage_max: maxOf(runs.map((x) => x.kv_cache_usage_max)),
      runs: runs.map(({ fb_used_mib: _fb, ...x }) => x)
    }
  };
  return { body, notes };
}

// selfhost/ledgerLive.mjs
var NO_REPO = "(no repository recorded)";
var LIVE_WINDOW_DAYS = 30;
var entryOf2 = (e) => {
  if (e && typeof e === "object" && e.row && typeof e.row === "object" && !Array.isArray(e.row)) {
    return { at: typeof e.received_at === "string" ? e.received_at : typeof e.row.at === "string" ? e.row.at : null, row: e.row };
  }
  const row = e && typeof e === "object" ? e : {};
  return { at: typeof row.at === "string" ? row.at : null, row };
};
var str2 = (v) => typeof v === "string" && v.trim() ? v : null;
var time = (iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isNaN(t) ? -Infinity : t;
};
var cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function engineOf(l) {
  const engine = str2(l.engine);
  const v = str2(l.engine_version);
  if (!v || l.engine_version_assumed === true) return engine;
  if (engine && v.toLowerCase().startsWith(engine.toLowerCase())) return v;
  return engine ? `${engine} ${v}` : v;
}
var newer = (a, b) => b.t !== a.t ? b.t > a.t : b.i > a.i;
function whatIsLive(rows, { now } = {}) {
  const nowMs = now == null ? Date.now() : typeof now === "number" ? now : Date.parse(now);
  const windowStart = nowMs - LIVE_WINDOW_DAYS * 864e5;
  const live = /* @__PURE__ */ new Map();
  const notAdmitted = /* @__PURE__ */ new Map();
  let overrides30 = 0;
  let refused30 = 0;
  let gates = 0;
  (rows ?? []).forEach((e, i) => {
    const { at: at2, row } = entryOf2(e);
    if (row.kind !== "gate") return;
    gates++;
    const t = time(at2);
    const ov = row.override && typeof row.override === "object" && !Array.isArray(row.override) ? row.override : null;
    const recent = t >= windowStart && t <= nowMs;
    if (recent && ov) overrides30++;
    if (recent && row.verdict === "refuse" && !ov) refused30++;
    const let_through = row.verdict === "admit" || !!ov;
    const sub = row.subject && typeof row.subject === "object" ? row.subject : {};
    const repo = str2(sub.repo);
    const launches = (Array.isArray(row.launches) ? row.launches : []).filter((l) => l && typeof l === "object");
    for (const m of Array.isArray(row.models) ? row.models : []) {
      const id = m && typeof m === "object" ? str2(m.id) : null;
      if (!id) continue;
      const key = `${repo ?? ""}\0${id}`;
      const cand = { t, i, at: at2, row, m, repo, sub, ov, launches };
      const map2 = let_through ? live : notAdmitted;
      const prev = map2.get(key);
      if (!prev || newer(prev, cand)) map2.set(key, cand);
    }
  });
  const out = [];
  for (const [key, c] of live) {
    const { m, row, sub, ov } = c;
    const named = c.launches.filter((l2) => str2(l2.model) === m.id).sort((a, b) => cmp(String(a.file ?? ""), String(b.file ?? "")));
    const l = named[0] ?? null;
    const later = notAdmitted.get(key);
    out.push({
      repo: c.repo ?? NO_REPO,
      repo_recorded: c.repo != null,
      model: m.id,
      commit: str2(m.pinned) ?? str2(m.resolved_to),
      pinned: !!str2(m.pinned),
      adapter_of: str2(m.adapter_of),
      repo_commit: str2(sub.commit),
      ref: str2(sub.ref),
      engine: l ? engineOf(l) : null,
      card: l && str2(l.card) ? `${Number.isInteger(l.gpus) && l.gpus > 0 ? l.gpus : 1} x ${l.card}` : null,
      launch_file: l ? str2(l.file) : null,
      verdict: row.verdict,
      override: ov ? { by: str2(ov.by), reason: str2(ov.reason) ?? str2(ov.how), at: str2(ov.at) } : null,
      by: str2(sub.by),
      at: c.at,
      run_url: str2(sub.run_url),
      later_not_admitted: later && newer(c, later) ? { verdict: later.row.verdict ?? null, at: later.at, run_url: str2(later.sub.run_url) } : null
    });
  }
  out.sort((a, b) => (a.repo_recorded !== b.repo_recorded ? a.repo_recorded ? -1 : 1 : cmp(a.repo, b.repo)) || cmp(a.model, b.model));
  return {
    as_of: Number.isNaN(nowMs) ? null : new Date(nowMs).toISOString(),
    counts: {
      models_live: out.length,
      repositories: new Set(out.map((x) => x.repo)).size,
      overrides_30d: overrides30,
      refused_30d: refused30,
      gate_runs: gates
    },
    live: out
  };
}
function ledgerViewOf(query) {
  const q = query ?? {};
  const one = (v) => Array.isArray(v) ? v[0] : v;
  const view = one(q.view);
  if (view == null || view === "") return null;
  if (String(view).toLowerCase() !== "live") return { error: "view must be live." };
  for (const k of ["since", "until", "format"]) {
    if (one(q[k]) != null && one(q[k]) !== "") return { error: `view=live is the latest decision per repository and model; it takes no ${k}. Drop ${k}, or drop view for an export.` };
  }
  return "live";
}
var short2 = (sha) => sha ? String(sha).slice(0, 12) : "";
function hubCommitUrl(model, commit) {
  return model && commit && /^[0-9a-f]{40}$/.test(commit) ? `https://huggingface.co/${model}/commit/${commit}` : null;
}
function whatIsLiveText(view) {
  const c = view.counts;
  const L = [];
  L.push(`  What is live  ${c.models_live} model${c.models_live === 1 ? "" : "s"} in ${c.repositories} repositor${c.repositories === 1 ? "y" : "ies"}, ${c.overrides_30d} override${c.overrides_30d === 1 ? "" : "s"} and ${c.refused_30d} refusal${c.refused_30d === 1 ? "" : "s"} in the last ${LIVE_WINDOW_DAYS} days`);
  if (!view.live.length) {
    L.push("", c.gate_runs ? "  No gate run in this record let a model through yet." : "  Nothing recorded yet. Record each run with: npx neurarch gate . --ledger https://www.neurarch.com/api/v1/gate (NEURARCH_API_KEY set), or --ledger ledger.jsonl for a local file.");
    return `${L.join("\n")}
`;
  }
  const head = ["repository", "model", "commit", "verdict", "engine on card", "by", "when"];
  const cells = view.live.map((x) => [
    x.repo,
    x.model,
    x.commit ? `${short2(x.commit)}${x.pinned ? "" : " (resolved)"}` : "none",
    x.override ? `${x.verdict}, overridden` : x.verdict,
    x.engine || x.card ? `${x.engine ?? "engine not named"}${x.card ? ` on ${x.card}` : ""}` : "",
    x.by ?? "",
    x.at ? String(x.at).replace("T", " ").slice(0, 16) : ""
  ]);
  const w = head.map((h, i) => Math.max(h.length, ...cells.map((r) => r[i].length)));
  const line = (r) => `  ${r.map((v, i) => v.padEnd(w[i])).join("  ").trimEnd()}`;
  L.push("", line(head));
  for (let k = 0; k < cells.length; k++) {
    L.push(line(cells[k]));
    const x = view.live[k];
    if (x.override) L.push(`    overridden by ${x.override.by ?? "nobody recorded"}: ${x.override.reason ?? "no reason recorded"}`);
    if (x.later_not_admitted) L.push(`    a later run was ${{ refuse: "refused", review: "held for review" }[x.later_not_admitted.verdict] ?? "not admitted"} at ${x.later_not_admitted.at ?? "a time not recorded"} and did not go live`);
    if (x.run_url) L.push(`    run: ${x.run_url}`);
  }
  return `${L.join("\n")}
`;
}

// src/utils/policy/plainText.ts
function stripTags(s2) {
  let out = s2;
  for (let i = 0; i < 8; i++) {
    const next = out.replace(/<[^>]+>/g, "");
    if (next === out) break;
    out = next;
  }
  return out;
}
function decodeEntities(s2) {
  return s2.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}
function mdCell(s2) {
  return s2.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

// src/utils/policy/engineRecord.ts
var ENGINE_LABEL2 = { vllm: "vLLM", sglang: "SGLang" };
var FAMILIES = [
  ["paligemma", /pali-?gemma/i],
  ["gemma", /\bgemma|(?<![a-z])t5gemma|embeddinggemma/i],
  ["qwen", /qwen|\bqwq\b/i],
  ["llama", /llama(?!\.cpp|[-_ ]?cpp|index)/i],
  ["deepseek", /deepseek/i],
  ["glm", /\bglm\b|\bglm-?\d|chatglm|cogvlm|cogagent/i],
  ["kimi", /\bkimi\b|moonshot/i],
  ["mistral", /mistral|mixtral|ministral|devstral|magistral|voxtral|pixtral|codestral/i],
  ["nemotron", /nemotron/i],
  ["gpt-oss", /gpt-?oss/i],
  ["phi", /\bphi-?\d|\bphi\b(?=[- ]?(\d|silica|mini|medium|vision))/i],
  ["granite", /granite/i],
  ["minicpm", /minicpm/i],
  ["internvl", /internvl|internlm/i],
  ["hermes", /hermes/i],
  ["minimax", /minimax/i],
  ["ernie", /ernie/i],
  ["hunyuan", /hunyuan/i],
  ["llava", /llava/i],
  ["whisper", /whisper/i],
  ["cohere", /\bcommand-?[ar]\b|\baya\b|cohere/i],
  ["smol", /smol(lm|vlm)/i],
  ["bge", /\bbge\b/i],
  ["jina", /\bjina/i],
  ["nomic", /nomic/i]
];
function familiesIn(text2) {
  const out = [];
  let rest = text2;
  for (const [name, re] of FAMILIES) {
    if (!re.test(rest)) continue;
    out.push(name);
    if (name === "paligemma") rest = rest.replace(/pali-?gemma/gi, " ");
  }
  return out;
}
function familyOf(modelId) {
  const [owner, name] = modelId.includes("/") ? modelId.split("/", 2) : ["", modelId];
  return familiesIn(name)[0] ?? familiesIn(owner)[0];
}
var KIND_RULES = [
  ["adapter", /\blora\b|\bdora\b|\bpeft\b|\badapters?\b/i],
  ["tool-calling", /tool[- _]?(call|pars|choice|use)|function[- ]call|\btool parser|reasoning[- _]pars|\bparser\b/i],
  ["prompt", /chat[- _]?template|\btemplate\b|\brenderer\b|\btokeniz|special tokens?|\bbos\b|\beos\b|system prompt|prompt format/i],
  ["quantization", /quanti[sz]|\bfp8\b|\bawq\b|\bgptq\b|\bgguf\b|bitsandbytes|\bint[48]\b|nvfp4|\bw4a16\b|\bw8a8\b|\bmxfp/i]
];
function classifyEngineChange(text2, section) {
  if (/breaking|deprecat|before you upgrade/i.test(section)) return "breaking";
  if (/^security/i.test(section)) return "security";
  for (const [kind, re] of KIND_RULES) if (re.test(text2)) return kind;
  for (const [kind, re] of KIND_RULES) if (re.test(section)) return kind;
  if (/model support|new models/i.test(section) && familiesIn(text2).length) return "model";
  return null;
}
var MAX_TEXT = 240;
var NUMBER_RANGE = new RegExp(`(\\d)\\s*[${String.fromCharCode(8211)}${String.fromCharCode(8212)}]\\s*(\\d)`, "g");
var LONG_DASH = new RegExp(`\\s*[${String.fromCharCode(8211)}${String.fromCharCode(8212)}]\\s*`, "g");
function plain(line) {
  const s2 = stripTags(line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")).replace(/[*`]+/g, "").replace(NUMBER_RANGE, "$1 to $2").replace(LONG_DASH, ", ").replace(/\s+/g, " ").replace(/^[\s:,;.]+|[\s:,;]+$/g, "").trim();
  return s2.length > MAX_TEXT ? `${s2.slice(0, MAX_TEXT - 3).replace(/\s+\S*$/, "")}...` : s2;
}
function releaseVersion(tag, name, body) {
  const heading = /^#\s+(?:vLLM\s+)?v?(\d+\.\d+\.\d+)\s*$/m.exec(body ?? "")?.[1];
  const titled = /v?(\d+\.\d+\.\d+)(?!\w)/.exec(name ?? "")?.[1];
  return heading ?? titled ?? /v?(\d+\.\d+\.\d+)/.exec(tag)?.[1];
}
var prsIn = (s2) => [...new Set([...s2.matchAll(/#(\d{3,6})\b/g)].map((m) => Number(m[1])))];
function splitClauses(text2) {
  const parts = [];
  let depth = 0;
  let cur = "";
  const refEnded = () => /\(#[^()]*\)$/.test(cur.trimEnd()) || /#\d{3,6}$/.test(cur.trimEnd());
  for (let i = 0; i < text2.length; i++) {
    const ch = text2[i];
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ";" || ch === "," && refEnded())) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
    if (depth === 0 && refEnded() && /^\s+and\s+/.test(text2.slice(i + 1))) {
      parts.push(cur);
      cur = "";
      i += /^\s+and/.exec(text2.slice(i + 1))[0].length;
    }
  }
  if (cur.trim()) parts.push(cur);
  const out = [];
  let carry2 = "";
  for (const p of parts) {
    const piece = `${carry2}${p}`;
    if (prsIn(p).length) {
      out.push(piece.trim());
      carry2 = "";
    } else carry2 = `${piece.trim()}; `;
  }
  if (carry2.trim()) {
    if (out.length) out[out.length - 1] += `; ${carry2.replace(/;\s*$/, "").trim()}`;
    else out.push(carry2.replace(/;\s*$/, "").trim());
  }
  return out.filter(Boolean);
}
var SKIP_SECTION = /^(release artifacts|python wheels|docker images|other artifacts|install|new contributors|contributors|dependencies|build|documentation|tl;dr|full changelog)\b/i;
var SUMMARY_TOP = /^(highlights|tl;dr)\b/i;
function parseEngineRelease(r) {
  const version = releaseVersion(r.tag, r.name, r.body);
  if (!version) return null;
  const drafts = [];
  const lines = (r.body ?? "").split(/\r?\n/);
  let top2 = "";
  let section = "";
  let depth = 0;
  let parent = "";
  const add = (label, body) => {
    for (const piece of splitClauses(body)) {
      const clause = piece.replace(/^\s*and\s+/i, "");
      const text2 = plain(label ? `${label}: ${clause}` : clause);
      if (!text2) continue;
      const kind = classifyEngineChange(`${label} ${clause}`, section);
      if (!kind) continue;
      const prs = prsIn(clause);
      if (!prs.length && kind !== "breaking" && kind !== "security") continue;
      const families = familiesIn(clause);
      drafts.push({ version, date: r.date, section, kind, text: text2, prs, families: families.length ? families : familiesIn(label), top: top2, depth });
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const h = /^(#{1,4})\s+(.+?)\s*$/.exec(raw);
    if (h) {
      const title = plain(h[2]);
      if (h[1].length <= 2) {
        top2 = title;
        depth = 2;
      } else depth = h[1].length;
      section = title;
      parent = "";
      continue;
    }
    const sum2 = /<summary>(.*?)<\/summary>/i.exec(raw);
    if (sum2) {
      section = plain(sum2[1]);
      depth = 3;
      parent = "";
      if (SKIP_SECTION.test(top2) && /full changelog/i.test(top2)) top2 = "Changelog";
      continue;
    }
    if (SKIP_SECTION.test(section) || SKIP_SECTION.test(top2) && section === top2) continue;
    const bold = /^\*\*([^*]+?):?\*\*:?\s*$/.exec(raw.trim());
    if (bold && !/^\s*[*-]\s/.test(raw)) {
      section = plain(bold[1]);
      depth = Math.max(depth, 3);
      parent = "";
      continue;
    }
    if (/^\s*\|/.test(raw)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(raw) || /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) continue;
      const cells = raw.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const refs = cells.filter((c) => /^(#\d+[,\s]*)+$/.test(c)).join(" ");
      const words = cells.filter((c) => c && !/^(#\d+[,\s]*)+$/.test(c) && !new RegExp(`^[${String.fromCharCode(8212)}-]$`).test(c));
      if (!words.length) continue;
      const said = words.join(": ");
      const kind = classifyEngineChange(said, section);
      if (kind) drafts.push({ version, date: r.date, section, kind, text: plain(said), prs: prsIn(refs), families: familiesIn(said), top: top2, depth });
      continue;
    }
    const b = /^(\s*)[*-]\s+(.+)$/.exec(raw);
    if (!b || !section) continue;
    const nested = b[1].length > 0;
    const lab = /^\*\*(.+?)\*\*:?\s*(.*)$/.exec(b[2]);
    if (!nested) {
      if (lab) {
        parent = plain(lab[1]);
        if (lab[2].trim()) add(parent, lab[2]);
      } else {
        parent = /:\s*$/.test(b[2]) ? plain(b[2]) : "";
        add("", b[2]);
      }
    } else if (lab && lab[2].trim()) add(parent ? `${parent}, ${plain(lab[1])}` : plain(lab[1]), lab[2]);
    else add(parent, lab ? lab[1] : b[2]);
  }
  const hasTopics = drafts.some((d) => !SUMMARY_TOP.test(d.top));
  const isSummary = (d) => SUMMARY_TOP.test(d.top) && (hasTopics || d.depth === 2) && d.kind !== "breaking";
  const rows = [];
  const claimed = /* @__PURE__ */ new Set();
  const texts = /* @__PURE__ */ new Set();
  const keep = (d) => {
    if (d.prs.length ? d.prs.every((p) => claimed.has(p)) : texts.has(d.text)) return;
    d.prs.forEach((p) => claimed.add(p));
    texts.add(d.text);
    rows.push({ version: d.version, date: d.date, section: d.section, kind: d.kind, text: d.text, prs: d.prs, families: d.families });
  };
  drafts.filter((d) => !isSummary(d)).forEach(keep);
  drafts.filter(isSummary).forEach(keep);
  return { version, rows };
}
function cmp2(a, b) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
var norm2 = (v) => {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(v);
  return m ? `${m[1]}.${m[2]}.${m[3] ?? 0}` : void 0;
};
function engineChangesSince(record, version, modelId, opts = {}) {
  const v = version ? norm2(version) : void 0;
  if (!v || !record.releases.length) return null;
  const newer2 = record.releases.filter((r) => cmp2(r.version, v) > 0);
  if (!newer2.length) return null;
  const latest = record.releases.map((r) => r.version).sort(cmp2).pop();
  const family = familyOf(modelId);
  const later = record.rows.filter((r) => cmp2(r.version, v) > 0);
  const rows = family ? later.filter((r) => r.families.includes(family)).sort((a, b) => cmp2(b.version, a.version)) : [];
  const adapterRows = opts.adapter ? later.filter((r) => r.kind === "adapter" && !r.families.length).length : 0;
  const breaking = later.filter((r) => r.kind === "breaking" && !(family && r.families.includes(family))).sort((a, b) => cmp2(b.version, a.version));
  const byKind = {};
  for (const r of rows) byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
  return { engine: record.engine ?? "vllm", version: v, latest, behind: newer2.length, family, rows, adapterRows, breaking, byKind };
}
var KIND_ORDER = ["tool-calling", "prompt", "adapter", "quantization", "security", "breaking", "model"];
var KIND_WORD = {
  adapter: "adapter loading",
  "tool-calling": "tool calling",
  prompt: "prompt rendering",
  quantization: "quantization",
  breaking: "breaking change",
  security: "security",
  model: "model support"
};
var FAMILY_NAME = { qwen: "Qwen", llama: "Llama", gemma: "Gemma", deepseek: "DeepSeek", glm: "GLM", kimi: "Kimi", mistral: "Mistral", nemotron: "Nemotron", "gpt-oss": "gpt-oss", phi: "Phi", granite: "Granite", minicpm: "MiniCPM", internvl: "InternVL", hermes: "Hermes", minimax: "MiniMax", ernie: "ERNIE", hunyuan: "Hunyuan", llava: "LLaVA", whisper: "Whisper", cohere: "Cohere", smol: "Smol", bge: "BGE", jina: "Jina", nomic: "Nomic", paligemma: "PaliGemma" };
var ENGINE_RECORD_URL = "https://www.neurarch.com/engine-changes/vllm.json";
function assessEngine(since) {
  if (!since) return [];
  const { rows, adapterRows, breaking } = since;
  if (!rows.length && !adapterRows && !breaking.length) return [];
  const fam = since.family ? FAMILY_NAME[since.family] ?? since.family : "";
  const rank = (k) => KIND_ORDER.indexOf(k);
  const kinds = Object.entries(since.byKind).sort((a, b) => rank(a[0]) - rank(b[0])).map(([k, n]) => `${n} ${KIND_WORD[k]}`).join(", ");
  const lead = [...rows].sort((a, b) => rank(a.kind) - rank(b.kind) || cmp2(b.version, a.version))[0];
  const parts = [];
  if (rows.length) parts.push(`${rows.length} change${rows.length === 1 ? "" : "s"} that name${rows.length === 1 ? "s" : ""} ${fam} (${kinds})`);
  if (adapterRows) parts.push(`${adapterRows} LoRA change${adapterRows === 1 ? "" : "s"} that name no model`);
  if (breaking.length) parts.push(`${breaking.length} breaking change${breaking.length === 1 ? "" : "s"} or removal${breaking.length === 1 ? "" : "s"}`);
  const said = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  const quote2 = (r) => `${r.text}${r.prs.length && !r.text.includes(`#${r.prs[0]}`) ? ` (#${r.prs[0]})` : ""}`;
  const examples = [lead ? `For ${fam}, in ${lead.version}: ${quote2(lead)}.` : "", breaking[0] ? `Newest removal, in ${breaking[0].version}: ${quote2(breaking[0])}.` : ""].filter(Boolean).join(" ");
  return [{
    lane: "behavior",
    severity: "low",
    kind: "engine-changes-since",
    message: `Served by ${ENGINE_LABEL2[since.engine] ?? since.engine} ${since.version}, ${since.behind} release${since.behind === 1 ? "" : "s"} behind ${since.latest}. Later release notes record ${said}. ${examples}`.replace(/\.\.+/g, ".").replace(/\s+$/, ""),
    fix: "Read these before moving the engine, and compare one output on the old and the new engine before go-live. The release notes say what changed, not whether it changes your outputs.",
    url: ENGINE_RECORD_URL
  }];
}

// src/utils/policy/report.ts
var word = (j) => j.effective === "block" ? "block" : j.effective === "warn" ? "warn " : j.effective === "info" ? "info " : "off  ";
function renderPolicyText(ev, opts) {
  const lines = [];
  const head = [
    opts.policyFile ? `policy ${opts.policyFile}${opts.presets?.length ? ` (extends ${opts.presets.join(", ")})` : ""}` : "no policy file",
    opts.baselineFile ? `baseline ${opts.baselineFile}` : null
  ].filter(Boolean).join(", ");
  lines.push(`  policy  ${head}`);
  const shown = ev.judged.filter((j) => opts.showAll || j.baseline !== "existing" && j.effective !== "off");
  for (const j of shown) {
    const tags = [
      j.severity !== j.effective && j.effective !== "off" ? `was ${j.severity}` : null,
      j.effective === "off" ? "off in policy" : null,
      j.baseline === "existing" ? "in baseline" : null,
      j.waiver ? `waived by ${j.waiver.owner} until ${j.waiver.expires}` : null
    ].filter(Boolean);
    lines.push(`    ${word(j)} ${j.rule}: ${j.title}${tags.length ? `  [${tags.join("; ")}]` : ""}`);
    if (j.waiver) lines.push(`           reason: ${j.waiver.reason}`);
  }
  const c = ev.counts;
  const hidden = ev.judged.length - shown.length;
  lines.push(`    ${c.gating ? `${c.gating} blocking` : "nothing blocks"}${c.waived ? `, ${c.waived} waived` : ""}${c.existing ? `, ${c.existing} in baseline` : ""}${c.off ? `, ${c.off} off` : ""}${hidden ? ` (${hidden} not shown; --all to show)` : ""}: exit ${ev.exitCode}`);
  return lines.join("\n") + "\n";
}

// src/utils/policy/modelScan.ts
var PICKLE = /\.(bin|pt|pth|pkl|ckpt)$/i;
function remoteCodeOf(info, self) {
  const refs = [];
  const take = (v) => {
    if (typeof v === "string") refs.push(v);
    else if (Array.isArray(v)) v.forEach(take);
    else if (v && typeof v === "object") Object.values(v).forEach(take);
  };
  take(info?.config?.auto_map);
  take(info?.config?.tokenizer_config?.auto_map);
  const crossRepo = [...new Set(refs.filter((r) => r.includes("--")).map((r) => r.split("--")[0]))].filter((r) => r !== self).sort();
  return { declared: refs.length > 0, crossRepo };
}
function codeFiles(info) {
  const out = {};
  for (const s2 of info?.siblings ?? []) if (s2.rfilename.endsWith(".py")) out[s2.rfilename] = s2.blobId ?? "";
  return out;
}
function codeChanged(before, after) {
  const a = codeFiles(before);
  const b = codeFiles(after);
  return [.../* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]).sort();
}
var WEIGHT_FILE = /\.(safetensors|bin|pt|pth|gguf|h5|msgpack|onnx|ckpt)$/i;
var TOKENIZER_FILE = /(^|\/)(tokenizer\.json|tokenizer_config\.json|special_tokens_map\.json|vocab\.json|vocab\.txt|merges\.txt|added_tokens\.json|[\w.-]*\.model|chat_template\.(jinja|json))$/i;
var CONFIG_FILE = /(^|\/)(config|generation_config|preprocessor_config|processor_config)\.json$/i;
var LICENCE_FILE = /(^|\/)(LICEN[CS]E|NOTICE|USE_POLICY)(\.\w+)?$/i;
function fileClass(path) {
  if (WEIGHT_FILE.test(path) && !/training_args|optimizer/.test(path)) return "weights";
  if (TOKENIZER_FILE.test(path)) return "tokenizer";
  if (CONFIG_FILE.test(path)) return "config";
  if (/\.py$/i.test(path)) return "code";
  if (LICENCE_FILE.test(path)) return "licence";
  return "other";
}
function filesDiffer(before, after) {
  if (!before?.siblings?.length || !after?.siblings?.length) return null;
  const key = (x) => x.lfs?.sha256 ?? x.blobId;
  const a = new Map(before.siblings.map((x) => [x.rfilename, key(x)]));
  const b = new Map(after.siblings.map((x) => [x.rfilename, key(x)]));
  if (![...a.values()].some(Boolean) || ![...b.values()].some(Boolean)) return null;
  const changed = [...a.keys()].filter((f) => b.has(f) && a.get(f) && b.get(f) && a.get(f) !== b.get(f)).sort();
  const added = [...b.keys()].filter((f) => !a.has(f)).sort();
  const removed = [...a.keys()].filter((f) => !b.has(f)).sort();
  return { changed, added, removed };
}
function weightFormat(info) {
  const names = (info?.siblings ?? []).map((s2) => s2.rfilename);
  if (names.some((n) => n.endsWith(".safetensors") || n.endsWith(".gguf"))) return "safetensors";
  if (names.some((n) => PICKLE.test(n) && !n.includes("optimizer") && !n.includes("training_args"))) return "pickle-only";
  return "none";
}
function recordedSince(changes, id, pinnedSha, pinnedDate) {
  const mine = changes.filter((c) => c.id === id).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  if (!pinnedSha) return mine;
  const short3 = pinnedSha.toLowerCase();
  const hit2 = (s2) => !!s2 && s2.toLowerCase().startsWith(short3);
  const at2 = mine.findIndex((c) => hit2(c.toSha));
  if (at2 >= 0) return mine.slice(at2 + 1);
  const from = mine.findIndex((c) => hit2(c.fromSha));
  if (from >= 0) return mine.slice(from);
  if (pinnedDate) return mine.filter((c) => c.date > pinnedDate);
  return null;
}
var TRIGGER_KINDS = /* @__PURE__ */ new Set(["conditional-literal", "outside-safe-subset"]);
var ATTN_FIELDS = ["_attn_implementation_internal", "_attn_implementation", "attn_implementation"];
var HUB_REPO2 = /^[A-Za-z0-9][\w.-]*\/[\w.-]+(?::[\w.-]+)?$/;
function attnRepoRefs(cfg) {
  const out = [];
  const visit3 = (o, prefix, depth) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return;
    for (const [k, v] of Object.entries(o)) {
      if (ATTN_FIELDS.includes(k) && typeof v === "string" && HUB_REPO2.test(v)) out.push([prefix + k, v]);
      else if (depth < 1 && v && typeof v === "object") visit3(v, `${prefix}${k}.`, depth + 1);
    }
  };
  visit3(cfg, "", 0);
  return out;
}
var CODE_MAP_FILES = ["tokenizer_config.json", "processor_config.json", "preprocessor_config.json"];
function codeMapFilesToRead(info) {
  if (!info || remoteCodeOf(info).declared) return [];
  const files = (info.siblings ?? []).map((x) => x.rfilename);
  if (!files.some((f) => /^[^/]+\.py$/.test(f))) return [];
  return CODE_MAP_FILES.filter((f) => files.includes(f));
}
function withCodeMaps(info, read) {
  const maps = read.map((j) => j && typeof j === "object" ? j.auto_map : void 0).filter((m) => m != null);
  if (!maps.length) return info;
  return { ...info, config: { ...info.config ?? {}, tokenizer_config: { ...info.config?.tokenizer_config ?? {}, auto_map: maps } } };
}
var changeUrl = (c) => c.commit;
function assessRef(r) {
  const out = [];
  const main = r.atMain ?? null;
  const pin = r.pinned ? r.atPin ?? null : main;
  const declared = remoteCodeOf(main ?? pin, r.id);
  const code = r.remoteCodeRuns === false ? { declared: false, crossRepo: [] } : declared;
  const moved = !!(r.pinned && main?.sha && !main.sha.toLowerCase().startsWith(r.pinned.toLowerCase()));
  const pinAbsent = !!(r.pinned && !r.atPin && main);
  if (pinAbsent && r.pinRead === "missing") {
    out.push({ lane: "hygiene", severity: "high", kind: "pin-not-found", message: `The Hub has no revision ${r.pinned} in ${r.id} (it answers 404 for it, and answers for main): a load or a launch pinned to it fails before it starts. A typo, or a commit removed from the history.`, fix: main?.sha ? `Pin a commit the repository has; main points at ${main.sha}.` : "Pin a 40-character commit the repository has.", url: `https://huggingface.co/${r.id}/commits/main` });
  } else if (pinAbsent && r.pinRead === "unread") {
    out.push({ lane: "hygiene", severity: "low", kind: "unreadable", message: `The Hub did not answer for the pinned revision ${(r.pinned ?? "").slice(0, 12)} (rate limiting or unreachable), so nothing at the pin was checked.` });
  }
  if (code.declared && !r.pinned) {
    out.push({ lane: "security", severity: "high", kind: "remote-code-unpinned", message: `Loads Python from the model repository (auto_map) and is not pinned: with trust_remote_code, whatever ${r.id} has on main runs in your process.`, fix: `Pin revision= to a commit you have read${code.crossRepo.length ? `, and code_revision= for ${code.crossRepo.join(", ")}` : ""}.` });
  }
  if (code.crossRepo.length && r.codeRevision !== true) {
    out.push({ lane: "security", severity: r.pinned ? "high" : "medium", kind: "remote-code-cross-repo", message: `Its auto_map imports code from ${code.crossRepo.join(", ")}. Loaded with trust_remote_code=True, transformers pins that code only with code_revision=; revision= alone pins ${r.id} and still loads the other repository's main.`, fix: `Pass code_revision=<commit of ${code.crossRepo[0]}>, or vendor the module.`, url: "https://github.com/huggingface/transformers/blob/v4.57.1/src/transformers/dynamic_module_utils.py#L595-L602" });
  }
  if (moved && r.atPin && main) {
    const files = codeChanged(r.atPin, main);
    if (files.length) out.push({ lane: "security", severity: "high", kind: "remote-code-changed", message: `Python in the repository changed since your pin: ${files.join(", ")}. Moving the pin runs different code.`, fix: `Read the diff before moving the pin: https://huggingface.co/${r.id}/compare (or git diff ${r.pinned.slice(0, 12)} main in a clone).` });
  }
  const fmtNow = weightFormat(main ?? pin);
  if (fmtNow === "pickle-only") {
    const was = r.pinned && r.atPin ? weightFormat(r.atPin) : null;
    out.push({ lane: "security", severity: was === "safetensors" ? "high" : "medium", kind: was === "safetensors" ? "weights-to-pickle" : "weights-pickle-only", message: was === "safetensors" ? "Weights moved from safetensors to a pickle format (.bin/.pt) since your pin; loading pickle can execute code." : "Weights are only in a pickle format (.bin/.pt); loading pickle can execute code (torch.load weights_only was bypassed in CVE-2025-32434, fixed in torch 2.6.0).", fix: "Prefer a safetensors revision, or load with torch>=2.6 and weights_only=True." });
  }
  const attnNow = attnRepoRefs(r.rawConfigMain ?? (r.pinned ? r.rawConfigPin : null));
  const attnPin = new Set(attnRepoRefs(r.rawConfigPin).map(([k, v]) => `${k}=${v}`));
  for (const [field, repo] of attnNow) {
    const added = r.pinned && r.rawConfigPin && !attnPin.has(`${field}=${repo}`);
    out.push({ lane: "security", severity: "high", kind: "config-remote-attention", message: `config.json${added ? " gained" : " sets"} ${field} = "${repo}"${added ? " since your pin" : ""}: a Hub repository named as the attention implementation. transformers before 5.3.0 downloads and runs that repository's code on load, with trust_remote_code=False (CVE-2026-4372).`, fix: "Use transformers >= 5.3.0, and read why a model config names another repository before loading it.", url: "https://github.com/advisories/GHSA-29pf-2h5f-8g72" });
  }
  const pinDate = r.pinned ? r.atPin?.lastModified : void 0;
  for (const l of r.securityRecorded ?? []) {
    if (l.lane !== "security" || l.id !== r.id) continue;
    if (r.pinned && (!pinDate || l.date <= pinDate)) continue;
    if (l.kind === "remote-code-config" && attnNow.length) continue;
    if (l.kind === "remote-code" && r.pinned && moved) continue;
    const held = l.kind === "remote-code-repo" && r.codeRevision === true;
    out.push({ lane: "security", severity: held ? "low" : l.kind === "remote-code-config" || l.kind === "remote-code-repo" && r.pinned ? "high" : "medium", kind: `recorded-${l.kind}`, message: `${l.date.slice(0, 10)}: ${l.sentence}${held ? " Your code_revision holds the code you pinned." : ""}`, ...l.commit ? { url: l.commit } : {} });
  }
  const since = recordedSince(r.recorded ?? [], r.id, r.pinned, r.atPin?.lastModified);
  const relevant = (since ?? []).filter((c) => !c.formatOnly);
  const triggers = relevant.flatMap((c) => (c.safety ?? []).filter((s2) => TRIGGER_KINDS.has(s2.kind)).map(() => c));
  for (const c of [...new Set(triggers)]) {
    out.push({ lane: "security", severity: "medium", kind: "template-trigger-branch", message: `${c.date.slice(0, 10)}: the chat template gained a branch on a literal string, the shape published template backdoors use. Not evidence of one; read it. ${c.sentence}`, url: changeUrl(c) });
  }
  if (!r.pinned) {
    out.push({ lane: "hygiene", severity: "medium", kind: "unpinned", message: `Not pinned to a commit: every run loads whatever ${r.id} has on main that day.`, fix: main?.sha ? `revision="${main.sha}"` : "Pin revision= to a 40-character commit." });
  }
  if (r.templateVerdict === "different") {
    out.push({ lane: "behavior", severity: "high", kind: "template-render-changed", message: "The chat template at main renders a different prompt than at your pin (system, multi-turn or tool-call conversation).", fix: `npx neurarch template-check ${r.id} --from ${r.pinned?.slice(0, 12)}` });
  }
  if (moved && r.atPin && main) {
    const d = filesDiffer(r.atPin, main);
    if (d) {
      const list = (fs) => fs.slice(0, 4).join(", ") + (fs.length > 4 ? ` +${fs.length - 4}` : "");
      const of = (cls, fs) => fs.filter((f) => fileClass(f) === cls);
      const weights = [...of("weights", d.changed), ...of("weights", d.removed)];
      const tok = [...of("tokenizer", d.changed), ...of("tokenizer", d.added), ...of("tokenizer", d.removed)];
      const cfg = of("config", d.changed);
      const lic = [...of("licence", d.changed), ...of("licence", d.added)];
      if (weights.length) out.push({ lane: "behavior", severity: "high", kind: "weights-changed", message: `Weight files differ between your pin and main: ${list(weights)}. Moving the pin loads different weights under the same name.`, fix: "Re-run your evaluation at the new commit before moving the pin." });
      if (tok.length || cfg.length) out.push({ lane: "behavior", severity: "medium", kind: "files-changed", message: `Changed since your pin: ${list([...tok, ...cfg])}.${r.templateVerdict === "same" ? " The chat template still renders the same prompt on the fixed conversations." : ""}` });
      if (lic.length) out.push({ lane: "hygiene", severity: "medium", kind: "licence-file-changed", message: `The licence text changed since your pin (${list(lic)}). Read it before moving the pin.` });
      const model = [...d.changed, ...d.added, ...d.removed].filter((f) => fileClass(f) !== "other");
      if (!model.length) {
        const rest = [...d.changed, ...d.added, ...d.removed];
        out.push({ lane: "hygiene", severity: "low", kind: "pin-behind-docs-only", message: `main has moved since your pin, and no model file differs${rest.length ? ` (only ${list(rest)})` : ""}. Moving the pin loads the same weights, tokenizer, config and code.` });
      }
    }
  }
  for (const c of relevant) {
    const eos = c.consequence?.eos != null;
    const render = c.templateRender?.verdict === "rendering-changed";
    const sev = eos || render ? "high" : c.classes.some((k) => k === "structural" || k === "tokenizer" || k === "generation-defaults" || k === "template") ? "medium" : "low";
    if (r.pinned) out.push({ lane: "behavior", severity: sev, kind: `upstream-${c.classes[0] ?? "change"}`, message: c.sentence, url: changeUrl(c) });
  }
  if (!r.pinned && relevant.length) {
    const last = relevant[relevant.length - 1];
    out.push({ lane: "behavior", severity: "low", kind: "upstream-history", message: `${relevant.length} recorded upstream change${relevant.length === 1 ? "" : "s"} to ${r.id}; the latest, ${last.date.slice(0, 10)}: ${last.sentence}`, url: `https://www.neurarch.com/changes/` });
  }
  if (r.pinned && !moved && main?.sha) {
    out.push({ lane: "hygiene", severity: "low", kind: "pin-current", message: "Pinned at the commit main points at now." });
  }
  if (r.pinned && since === null && r.tracked && !(pinAbsent && r.pinRead)) {
    out.push({ lane: "behavior", severity: "low", kind: "pin-not-located", message: "The pinned commit is not in the recorded history and its date could not be read, so recorded changes since it are not listed." });
  }
  const rank = { security: 0, behavior: 1, hygiene: 2 };
  const sevRank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.lane] - rank[b.lane] || sevRank[a.severity] - sevRank[b.severity]);
}
var scanExitCode = (all) => all.some((fs) => fs.some((f) => f.severity === "high")) ? 1 : 0;
function matchParen(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i);
      const d = triple ? c.repeat(3) : c;
      i += d.length;
      while (i < src.length && !src.startsWith(d, i)) {
        if (src[i] === "\\") i++;
        i++;
      }
      i += d.length - 1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}
function appendArgs(src, open, close, items) {
  const inner = src.slice(open + 1, close - 1);
  let end = close - 1;
  while (end > open + 1 && /\s/.test(src[end - 1])) end--;
  const multiline = inner.includes("\n");
  const trailingComma = src[end - 1] === ",";
  if (!multiline) {
    const sep = end === open + 1 ? "" : trailingComma ? " " : ", ";
    return src.slice(0, end) + sep + items.join(", ") + src.slice(end);
  }
  const lastLineStart = src.lastIndexOf("\n", end - 1) + 1;
  const indent = /^\s*/.exec(src.slice(lastLineStart, end))[0];
  const body = items.map((x) => `${indent}${x},`).join("\n");
  return src.slice(0, end) + (trailingComma ? "" : ",") + "\n" + body + src.slice(end);
}
var ST_CALLS = /(^|\.)(SentenceTransformer|CrossEncoder|SparseEncoder)$/;
function fixPythonCall(src, line, api, set2) {
  const lines = src.split("\n");
  const startOfLine = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  const name = api.split(".").pop();
  const re = new RegExp(`\\b${name}\\s*\\(`, "g");
  re.lastIndex = startOfLine;
  const m = re.exec(src);
  if (!m || m.index > startOfLine + (lines[line - 1]?.length ?? 0)) return { skipped: `could not find ${api}( at line ${line}` };
  const open = m.index + m[0].length - 1;
  const close = matchParen(src, open);
  if (close < 0) return { skipped: "unbalanced call" };
  const call = src.slice(open, close);
  if (/\*\*\s*\w/.test(call)) return { skipped: "the call passes **kwargs; add code_revision where that dict is built" };
  const items = [];
  if (set2.revision && !/\brevision\s*=/.test(call.replace(/code_revision/g, ""))) items.push(`revision="${set2.revision}"`);
  let out = src;
  if (set2.codeRevision && !/code_revision/.test(call)) {
    if (ST_CALLS.test(api)) {
      for (const kw of ["model_kwargs", "config_kwargs"]) {
        const k = new RegExp(`\\b${kw}\\s*=\\s*`).exec(call);
        if (k) {
          const at2 = open + k.index + k[0].length;
          if (out[at2] !== "{") return { skipped: `${kw} is not a literal dict; add "code_revision": "${set2.codeRevision}" to it` };
          out = out.slice(0, at2 + 1) + `"code_revision": "${set2.codeRevision}", ` + out.slice(at2 + 1);
        } else items.push(`${kw}={"code_revision": "${set2.codeRevision}"}`);
      }
    } else items.push(`code_revision="${set2.codeRevision}"`);
  }
  if (!items.length && out === src) return { skipped: "already holds both" };
  const close2 = matchParen(out, open);
  return { src: items.length ? appendArgs(out, open, close2, items) : out };
}
function fixShellLine(src, line, set2) {
  const lines = src.split("\n");
  let end = line - 1;
  while (end < lines.length - 1 && /\\\s*$/.test(lines[end])) end++;
  const logical = lines.slice(line - 1, end + 1).join("\n");
  const add = [];
  if (set2.revision && !/--revision\b/.test(logical)) add.push(`--revision ${set2.revision}`);
  if (set2.codeRevision && !/--code-revision\b/.test(logical)) add.push(`--code-revision ${set2.codeRevision}`);
  if (!add.length) return { skipped: "already holds both" };
  const l = lines[end];
  const cm = /\s+#.*$/.exec(l);
  const body = cm ? l.slice(0, cm.index) : l;
  lines[end] = `${body.replace(/\s+$/, "")} ${add.join(" ")}${cm ? cm[0] : ""}`;
  return { src: lines.join("\n") };
}
var NIST_MAP = {
  security: ["NIST SP 800-218A PW.4.4 (verify integrity, provenance and security of acquired AI models; scan for malicious content before use)"],
  behavior: ["NIST SP 800-218A PW.4.4 (verify acquired AI components, including configuration parameters, before use)"],
  hygiene: ["NIST SP 800-218A PS.3.1 (version and track AI models in asset inventories)", "NIST AI 600-1 GV-1.6-003 (record versions of underlying models)"]
};
var CVE_OF = { "config-remote-attention": "CVE-2026-4372", "weights-pickle-only": "CVE-2025-32434", "weights-to-pickle": "CVE-2025-32434" };
var purl = (id, sha) => `pkg:huggingface/${id}${sha ? `@${sha.toLowerCase()}` : ""}`;
function scanBom(models, meta) {
  const components = [];
  const dependencies = [];
  const vulnerabilities = [];
  const seen = /* @__PURE__ */ new Set();
  for (const m of models) {
    const ref = purl(m.id, m.pinned ?? m.mainSha);
    if (seen.has(ref)) continue;
    seen.add(ref);
    components.push({
      "bom-ref": ref,
      type: "machine-learning-model",
      name: m.id,
      version: m.pinned ?? (m.mainSha ? `main@${m.mainSha}` : "main"),
      purl: ref,
      externalReferences: [{ type: "distribution", url: `https://huggingface.co/${m.id}${m.pinned ? `/tree/${m.pinned}` : ""}` }],
      properties: [
        { name: "neurarch:pinned", value: m.pinned ? "true" : "false" },
        ...m.mainSha ? [{ name: "neurarch:upstreamMain", value: m.mainSha }] : [],
        ...m.sites.map((s2) => ({ name: "neurarch:callSite", value: s2 }))
      ]
    });
    const deps = [];
    for (const c of m.codeRepos ?? []) {
      const cref = purl(c.id, c.sha);
      deps.push(cref);
      if (!seen.has(cref)) {
        seen.add(cref);
        components.push({ "bom-ref": cref, type: "library", name: c.id, version: c.sha ?? "main", purl: cref, description: "Python modules imported through auto_map from another repository", properties: [{ name: "neurarch:codeRevisionHeld", value: c.held ? "true" : "false" }] });
      }
    }
    if (deps.length) dependencies.push({ ref, dependsOn: deps });
    for (const f of m.findings) {
      if (f.kind === "pin-current") continue;
      const cve = CVE_OF[f.kind];
      vulnerabilities.push({
        "bom-ref": `${ref}#${f.kind}-${vulnerabilities.length}`,
        id: cve ?? `NEURARCH-${f.kind}`,
        source: cve ? { name: "NVD", url: `https://nvd.nist.gov/vuln/detail/${cve}` } : { name: "neurarch", url: "https://www.neurarch.com/changes/" },
        ratings: [{ severity: f.severity === "high" ? "high" : f.severity === "medium" ? "medium" : "low", method: "other" }],
        description: f.message,
        ...f.fix ? { recommendation: f.fix } : {},
        affects: [{ ref }],
        properties: [{ name: "neurarch:lane", value: f.lane }, ...NIST_MAP[f.lane].map((v) => ({ name: "neurarch:maps-to", value: v })), ...f.url ? [{ name: "neurarch:evidence", value: f.url }] : []]
      });
    }
  }
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: meta.serial,
    version: 1,
    metadata: {
      timestamp: meta.timestamp,
      tools: { components: [{ type: "application", name: meta.tool, version: meta.version }] },
      properties: [
        { name: "neurarch:maps-to", value: "NIST SP 800-218A PS.3.2 (provenance data for all components, e.g. in an SBOM)" },
        { name: "neurarch:maps-to", value: "NIST AI 600-1 GV-1.6-003 (inventory records versions of underlying models)" },
        { name: "neurarch:note", value: "The NIST items are recommendations. This BOM is evidence toward them, not a certification. Lanes: security = code that runs on load or weights that can execute; behavior = what the model receives changed, not a vulnerability; hygiene = not pinned." }
      ]
    },
    components,
    dependencies,
    vulnerabilities
  };
}

// src/utils/policy/hostRetirements.ts
var RETIREMENT_RECORD_URL = "https://www.neurarch.com/retirements/index.json";
var HOST_LABEL = { together: "Together AI", tinker: "Tinker", openai: "OpenAI", anthropic: "Anthropic" };
var RETIREMENT_SOURCES = {
  together: "https://docs.together.ai/docs/deprecations.md",
  tinker: "https://tinker-docs.thinkingmachines.ai/tinker/model-deprecations/",
  openai: "https://developers.openai.com/api/docs/deprecations.md",
  anthropic: "https://docs.claude.com/en/docs/about-claude/model-deprecations.md"
};
var API_HOSTS = ["openai", "anthropic"];
var MONTHS = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };
function isoDate(s2) {
  const t = s2.replace(/\*/g, "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),\s*(\d{4})$/);
  const month = m && (MONTHS[m[1].toLowerCase()] ?? Object.entries(MONTHS).find(([k]) => k.startsWith(m[1].toLowerCase()) && m[1].length >= 3)?.[1]);
  if (m && month) return `${m[3]}-${month}-${m[2].padStart(2, "0")}`;
  return null;
}
var cell = (s2) => s2.replace(/`/g, "").replace(/\\\*/g, "").trim();
function parseTogether(md, source = RETIREMENT_SOURCES.together) {
  const rows = [];
  let service = null;
  let hasReplacement = false;
  for (const line of md.split("\n")) {
    const h = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (h) {
      const title = h[2].toLowerCase();
      if (title === "scheduled deprecations" || title === "inference") service = "serverless inference";
      else if (title === "fine-tuning") service = "fine-tuning";
      else if (h[1] === "##" && title !== "deprecation history") service = null;
      continue;
    }
    if (!service || !line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map(cell);
    if (/^removal date$/i.test(cells[0] ?? "")) {
      hasReplacement = /replacement/i.test(cells[2] ?? "");
      continue;
    }
    const date = isoDate(cells[0] ?? "");
    if (!date || !cells[1]) continue;
    rows.push({ host: "together", service, model: cells[1], date, replacement: hasReplacement && cells[2] ? cells[2] : null, source });
  }
  return rows;
}
function parseTinker(html, source = RETIREMENT_SOURCES.tinker) {
  const rows = [];
  const text2 = (s2) => decodeEntities(stripTags(s2)).replace(/\s+/g, " ").trim();
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = (tr.match(/<td[\s\S]*?<\/td>/gi) ?? []).map(text2);
    if (cells.length < 2) continue;
    const date = isoDate(cells[0]);
    if (!date || !cells[1]) continue;
    rows.push({ host: "tinker", service: "training and sampling", model: cells[1], date, replacement: cells[2] || null, source });
  }
  return rows;
}
function parseOpenAI(md, source = RETIREMENT_SOURCES.openai) {
  const rows = [];
  let on = false, replCol = -1;
  for (const line of md.split("\n")) {
    if (!line.startsWith("|")) {
      on = false;
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (/^shutdown date$/i.test(cells[0] ?? "")) {
      on = /^affected model/i.test(cells[1] ?? "");
      replCol = cells.findIndex((c) => /recommended/i.test(c));
      continue;
    }
    if (!on) continue;
    const date = isoDate(cells[0] ?? "");
    if (!date) continue;
    const repl = replCol >= 0 ? (cells[replCol] ?? "").match(/`([^`]+)`/)?.[1] ?? null : null;
    for (const m of (cells[1] ?? "").matchAll(/`([A-Za-z0-9][\w.:-]*)`/g)) rows.push({ host: "openai", service: "API", model: m[1], date, replacement: repl, source });
  }
  return rows;
}
function parseAnthropic(md, source = RETIREMENT_SOURCES.anthropic) {
  const replacement = /* @__PURE__ */ new Map();
  for (const line of md.split("\n")) {
    const cells = line.startsWith("|") ? line.split("|").slice(1, -1).map((c) => c.replace(/`/g, "").trim()) : [];
    if (cells.length >= 3 && isoDate(cells[0]) && /^claude-/.test(cells[1]) && /^claude-/.test(cells[2])) replacement.set(cells[1], cells[2]);
  }
  const rows = [];
  let on = false;
  for (const line of md.split("\n")) {
    if (!line.startsWith("|")) {
      on = false;
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((c) => c.replace(/`/g, "").trim());
    if (/^api model name$/i.test(cells[0] ?? "")) {
      on = true;
      continue;
    }
    if (!on || !/^(deprecated|retired)$/i.test(cells[1] ?? "")) continue;
    const date = isoDate(cells[3] ?? "");
    if (!date || !/^claude-/.test(cells[0])) continue;
    rows.push({ host: "anthropic", service: "API", model: cells[0], date, replacement: replacement.get(cells[0]) ?? null, source });
  }
  return rows;
}
function mergeRows(prior, fresh) {
  const key = (r) => `${r.host}|${r.service}|${r.model.toLowerCase()}|${r.date}`;
  const out = /* @__PURE__ */ new Map();
  for (const r of prior) out.set(key(r), r);
  for (const r of fresh) out.set(key(r), r);
  return [...out.values()].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : key(a).localeCompare(key(b)));
}
var bareName = (s2) => s2.replace(/\s*\(.*?\)\s*/g, "").trim().toLowerCase();
function retirementsFor(hubId, rows) {
  const id = hubId.toLowerCase();
  const name = id.split("/").pop() ?? id;
  return rows.filter((r) => !API_HOSTS.includes(r.host) && (r.model.includes("/") ? r.model.toLowerCase() === id : bareName(r.model) === name));
}
function retirementFindings(hubId, rows, today2) {
  return retirementsFor(hubId, rows).slice(0, 3).map((r) => {
    const when = r.date >= today2 ? `removes it from ${r.service} on ${r.date}` : `removed it from ${r.service} on ${r.date}`;
    return {
      lane: "hygiene",
      severity: "low",
      kind: "host-retirement",
      message: `${HOST_LABEL[r.host]} ${when}${r.model.includes("/") ? "" : ` (listed as ${r.model})`}. This matters if you fine-tune or serve it there; your own copy is unaffected.`,
      ...r.replacement ? { fix: `the host suggests ${r.replacement}` } : {},
      url: r.source.replace(/\.md$/, "")
    };
  });
}
function apiModelRefs(text2, known) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const lines = text2.split("\n");
  const re = /["'`](?:(?:openai|anthropic|azure|bedrock)\/)?([A-Za-z0-9][\w.:-]{2,80})["'`]|\bmodel(?:_name)?\s*:\s*(?:(?:openai|anthropic|azure)\/)?([A-Za-z0-9][\w.:-]{2,80})\s*$/g;
  lines.forEach((l, i) => {
    for (const m of l.matchAll(re)) {
      const id = m[1] ?? m[2];
      if (id && known.has(id) && !seen.has(`${id}@${i}`)) {
        seen.add(`${id}@${i}`);
        out.push({ id, line: i + 1 });
      }
    }
  });
  return out;
}
function apiRetirementFindings(id, rows, today2) {
  const r = rows.filter((x) => API_HOSTS.includes(x.host) && x.model === id).sort((a, b) => a.date < b.date ? -1 : 1)[0];
  if (!r) return [];
  const past = r.date < today2;
  return [{
    lane: "hygiene",
    severity: past ? "medium" : "low",
    kind: "api-retirement",
    message: past ? `${HOST_LABEL[r.host]} retired ${id} on ${r.date}: calls to it fail.` : `${HOST_LABEL[r.host]} retires ${id} on ${r.date}; calls to it fail from then.`,
    ...r.replacement ? { fix: `the host suggests ${r.replacement}` } : {},
    url: r.source.replace(/\.md$/, "")
  }];
}

// src/utils/policy/upstreamWatch.ts
var WATCH_KINDS = [
  "chat-template",
  "weights",
  "erased-commit",
  "licence",
  "remote-code",
  "retirement",
  "repository",
  "structural",
  "tokenizer",
  "generation-defaults",
  "new-commit"
];
var WATCH_KIND_LABEL = {
  "chat-template": "chat template",
  weights: "weights",
  "erased-commit": "erased commit",
  licence: "licence",
  "remote-code": "remote code",
  retirement: "host retirement",
  repository: "repository owner",
  structural: "config",
  tokenizer: "tokenizer",
  "generation-defaults": "generation defaults",
  "new-commit": "new commit"
};
var KIND_RANK = Object.fromEntries(WATCH_KINDS.map((k, i) => [k, i]));
var hit = (sha, pin) => !!sha && sha.toLowerCase().startsWith(pin.toLowerCase());
var day = (iso) => iso.slice(0, 10);
function changeKinds(c) {
  if (c.formatOnly) return [];
  const out = [];
  if ((c.keys ?? []).some((k) => k.file === "weights" && k.key === "safetensors" && !k.formatOnly)) out.push("weights");
  const verdict = c.templateRender?.verdict;
  if (c.classes.includes("template") && verdict !== "cosmetic") out.push("chat-template");
  for (const k of ["structural", "tokenizer", "generation-defaults"]) if (c.classes.includes(k)) out.push(k);
  return [...new Set(out)].sort((a, b) => KIND_RANK[a] - KIND_RANK[b]);
}
function changeWhat(c, kinds) {
  const v = c.templateRender?.verdict;
  if (kinds.includes("chat-template") && v === "unrendered" && !/render/i.test(c.sentence)) return `${c.sentence} The template text changed; whether it renders a different prompt was not checked.`;
  return c.sentence;
}
function watchEvents(r) {
  const notes = [];
  const events = [];
  const mine = r.record.changes.filter((c) => c.id === r.id).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  let cut = null;
  let rows;
  if (r.since) {
    cut = r.since;
    rows = mine.filter((c) => c.date > r.since);
  } else if (r.pinned) {
    rows = recordedSince(r.record.changes, r.id, r.pinned, r.pinnedDate);
    const at2 = mine.find((c) => hit(c.toSha, r.pinned));
    cut = r.pinnedDate ?? at2?.date ?? null;
    if (rows === null) notes.push(`The pinned commit ${r.pinned.slice(0, 12)} is not in the recorded history and the Hub gave no date for it, so recorded changes since it are not listed.`);
  } else {
    return { events: [], cut: null, notes: [`Not pinned to a commit, so there is nothing to compare against. Pin it first (npx neurarch pin-check prints the revision to add), or pass --since <date>.`] };
  }
  for (const c of rows ?? []) {
    const kinds = changeKinds(c);
    if (!kinds.length) continue;
    events.push({ model: r.id, kind: kinds[0], kinds, date: c.date, what: changeWhat(c, kinds), source: c.commit ?? `https://huggingface.co/${r.id}/commits/main`, key: `change:${c.toSha ?? c.date}` });
  }
  const after = (d) => cut !== null && d > cut;
  for (const l of r.record.lanes ?? []) {
    if (l.id !== r.id || !after(l.date)) continue;
    const kind = l.lane === "security" || l.kind.startsWith("remote-code") ? "remote-code" : l.kind === "licence" || l.kind === "licence-file" || l.kind === "gating" ? "licence" : null;
    if (!kind) continue;
    events.push({ model: r.id, kind, kinds: [kind], date: l.date, what: l.sentence, source: l.commit ?? `https://huggingface.co/${r.id}/commits/main`, key: `lane:${l.kind}:${l.toSha ?? l.date}` });
  }
  if (r.record.observations === void 0) notes.push("The published record has no observations field yet, so commits erased from main are not checked.");
  for (const o of r.record.observations ?? []) {
    if (o.id !== r.id) continue;
    const yours = o.kind === "rewritten" && !!r.pinned && hit(o.lostSha, r.pinned);
    if (!yours && !after(o.at)) continue;
    if (o.kind === "rewritten") {
      const what = yours ? `The commit you pin, ${o.lostSha.slice(0, 12)}, was at the head of main and is no longer in its history (seen ${day(o.at)}; main is now ${o.newSha.slice(0, 12)}). A load pinned to it may stop resolving, and the record holds the only copy of what it contained.` : `main was rewritten: the head ${o.lostSha.slice(0, 12)} the daily record saw is no longer in its history (seen ${day(o.at)}; main is now ${o.newSha.slice(0, 12)}).`;
      events.push({ model: r.id, kind: "erased-commit", kinds: ["erased-commit"], date: o.at, what, source: `https://huggingface.co/${r.id}/commits/main`, key: `obs:rewritten:${o.lostSha}` });
    } else if (o.kind === "owner") {
      events.push({ model: r.id, kind: "repository", kinds: ["repository"], date: o.at, what: `The Hub now reports this repository as ${o.after.canonicalId} (owner ${o.after.author ?? "unknown"}), was ${o.before.canonicalId} (owner ${o.before.author ?? "unknown"}), seen ${day(o.at)}. Check who controls the name before moving the pin.`, source: `https://huggingface.co/${o.after.canonicalId}`, key: `obs:owner:${o.at}` });
    } else if (o.kind === "gone") {
      events.push({ model: r.id, kind: "repository", kinds: ["repository"], date: o.at, what: `The repository stopped answering (HTTP ${o.status}) on ${day(o.at)}. A deleted name can be registered again by someone else.`, source: `https://huggingface.co/${r.id}`, key: `obs:gone:${o.at}` });
    }
  }
  for (const t of retirementsFor(r.id, r.retirements ?? [])) {
    if (cut !== null && t.date < day(cut)) continue;
    events.push({ model: r.id, kind: "retirement", kinds: ["retirement"], date: t.date, what: `${HOST_LABEL[t.host]} ${r.today && t.date < r.today ? "retired it from" : "retires it from"} ${t.service} on ${t.date}${t.replacement ? `; the host suggests ${t.replacement}` : ""}. Your own copy is unaffected; this matters if you fine-tune or serve it there.`, source: t.source.replace(/\.md$/, ""), key: `retire:${t.host}:${t.service}:${t.date}` });
  }
  const m = r.main;
  if (r.pinned && m?.sha && !hit(m.sha, r.pinned) && (!m.lastModified || cut === null || m.lastModified > cut)) {
    events.push({ model: r.id, kind: "new-commit", kinds: ["new-commit"], date: m.lastModified ?? cut ?? "", what: `main is at ${m.sha.slice(0, 12)}${m.lastModified ? `, committed ${day(m.lastModified)}` : ""}; you pin ${r.pinned.slice(0, 12)}. Run neurarch gate at ${m.sha.slice(0, 12)} before moving the pin.`, source: `https://huggingface.co/${r.id}/commits/main`, key: `main:${m.sha}` });
  }
  return { events: sortEvents(events), cut, notes };
}
function sortEvents(es) {
  return [...es].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : KIND_RANK[a.kind] - KIND_RANK[b.kind] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
function mergeEvents(lists) {
  const seen = /* @__PURE__ */ new Map();
  for (const l of lists) for (const e of l) if (!seen.has(e.key)) seen.set(e.key, e);
  return sortEvents([...seen.values()]);
}
function watchExitCode(events, failOn) {
  if (!failOn.length) return 0;
  const want = new Set(failOn);
  return events.some((e) => e.kinds.some((k) => want.has(k))) ? 1 : 0;
}
function parseFailOn(v) {
  const parts = v.split(",").map((s2) => s2.trim()).filter(Boolean);
  if (!parts.length) return { error: "--fail-on needs a comma-separated list of kinds" };
  const bad = parts.filter((p) => !WATCH_KINDS.includes(p));
  if (bad.length) return { error: `--fail-on: unknown kind ${bad.join(", ")} (kinds: ${WATCH_KINDS.join(", ")})` };
  return { kinds: parts };
}
var WATCH_LABEL = "neurarch-watch";
var watchMarker = (model) => `<!-- neurarch-watch:${model} -->`;
function watchIssueTitle(model, events) {
  const kinds = [...new Set(events.flatMap((e) => e.kinds))].filter((k) => k !== "new-commit" || events.every((e) => e.kind === "new-commit"));
  kinds.sort((a, b) => KIND_RANK[a] - KIND_RANK[b]);
  const shown = kinds.slice(0, 2).map((k) => WATCH_KIND_LABEL[k]);
  return `Upstream change: ${model} (${shown.join(", ")}${kinds.length > 2 ? `, +${kinds.length - 2} more` : ""})`;
}
function watchIssueBody(model, events, sites, record) {
  const pins = [...new Set(sites.map((s2) => s2.pinned))];
  const lines = [
    watchMarker(model),
    `\`neurarch watch\` compared the pin${pins.length === 1 ? "" : "s"} of [${model}](https://huggingface.co/${model}) in this repository against the upstream change record and found ${events.length} event${events.length === 1 ? "" : "s"} after the pinned commit.`,
    "",
    "### Pinned at",
    "",
    ...sites.map((s2) => `- \`${s2.site}\` at \`${s2.pinned.slice(0, 12)}\``),
    "",
    "### What changed upstream, newest first",
    "",
    "| Date | Kind | What changed | Source |",
    "| --- | --- | --- | --- |",
    ...events.map((e) => `| ${day(e.date)} | ${e.kinds.map((k) => WATCH_KIND_LABEL[k]).join(", ")} | ${mdCell(e.what)} | [link](${e.source}) |`),
    "",
    "### Next step",
    "",
    `Before you move the pin, run \`npx neurarch gate .\` with the new commit in place, so the scan, the serving check and the template check run at that commit. To see what the template does at both commits: \`npx neurarch template-check ${model} --from ${(pins[0] ?? "").slice(0, 12)}\`.`,
    "",
    `Read from ${record.url}. The daily record starts on ${record.startsOn}; earlier rows come from the model's Hub git history, where the Hub still has it, so a commit erased before ${record.startsOn} is not in it. This issue is updated in place on the next run and is never closed automatically.`
  ];
  return lines.join("\n") + "\n";
}
function planIssue(existing, model, title, body) {
  const marker = watchMarker(model);
  const mine = existing.filter((i) => (i.body ?? "").includes(marker)).sort((a, b) => b.number - a.number);
  const open = mine.find((i) => i.state === "open");
  if (open) return open.body === body && open.title === title ? { action: "unchanged", number: open.number } : { action: "update", number: open.number, title, body };
  const closed = mine[0];
  if (closed && closed.body === body) return { action: "unchanged", number: closed.number };
  return { action: "create", title, body, ...closed ? { closed: closed.number } : {} };
}

// src/utils/policy/standing.ts
var RECORD_STARTS_ON = "2026-10-18";
var STANDING_WINDOW_DAYS = 30;
var STANDING_TEXT_MODELS = 6;
var SITE = "https://www.neurarch.com";
var changesPageFor = (id) => `${SITE}/changes-feeds/models/${id}.html`;
var day2 = (iso) => iso.slice(0, 10);
var minusDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
var idsOf = (m) => [.../* @__PURE__ */ new Set([m.id, ...m.hubId ? [m.hubId] : []])];
function buildStanding(input) {
  const { record, today: today2 } = input;
  const from30 = minusDays(today2, STANDING_WINDOW_DAYS);
  const models = input.models.map((m) => {
    const base = { id: m.id, pinned: m.pinned, sites: m.sites, mainMoved: m.pinned && m.mainSha ? !m.mainSha.toLowerCase().startsWith(m.pinned.toLowerCase()) : null };
    const window = m.pinned ? { kind: "since-pin", from: m.pinnedDate ? day2(m.pinnedDate) : null } : { kind: "last-days", days: STANDING_WINDOW_DAYS, from: from30 };
    const notChecked = (reason, page2 = null) => ({ ...base, status: "not-checked", window, events: [], reason, page: page2 });
    if (!record) return notChecked(`the change record could not be read${input.recordError ? ` (${input.recordError})` : ""}`);
    const ids = idsOf(m);
    const withRows = ids.find((id) => record.changes.some((c) => c.id === id) || (record.lanes ?? []).some((l) => l.id === id) || (record.observations ?? []).some((o) => o.id === id));
    const listed = withRows ? void 0 : ids.find((id) => input.presence?.[id]?.state === "listed");
    const rid = withRows ?? listed;
    if (!rid) {
      const unknown = ids.map((id) => input.presence?.[id]).find((p) => !p || p.state === "unknown");
      if (unknown) return notChecked(`whether the change record tracks it could not be read (${unknown.state === "unknown" ? unknown.why : "not asked"})`);
      const n = record.counts?.tracked;
      return notChecked(`not in the change record${n ? ` (it tracks ${n} models daily)` : ""}`);
    }
    const page = changesPageFor(rid);
    if (!withRows) return { ...base, status: "unchanged", window, events: [], page };
    if (m.pinned && recordedSince(record.changes, rid, m.pinned, m.pinnedDate ?? void 0) === null) return notChecked(`the pinned commit ${m.pinned.slice(0, 12)} is not in the record and the Hub gave no date for it`, page);
    const res = m.pinned ? watchEvents({ id: rid, pinned: m.pinned, pinnedDate: m.pinnedDate ?? void 0, main: null, record, retirements: [], today: today2 }) : watchEvents({ id: rid, since: from30, main: null, record, retirements: [], today: today2 });
    const win = m.pinned ? { kind: "since-pin", from: res.cut ? day2(res.cut) : null } : window;
    const events = res.events.filter((e) => e.kind !== "new-commit" && e.kind !== "retirement").map((e) => ({ date: e.date, kinds: e.kinds, what: e.what, source: e.source }));
    const all = !m.pinned && !events.length ? watchEvents({ id: rid, since: "0000-01-01", main: null, record, retirements: [], today: today2 }).events.filter((e) => e.kind !== "new-commit" && e.kind !== "retirement") : [];
    return { ...base, status: events.length ? "changed" : "unchanged", window: win, events, page, ...all.length ? { latest: day2(all[0].date) } : {} };
  });
  return { recordUrl: input.recordUrl, recordStartsOn: RECORD_STARTS_ON, windowDays: STANDING_WINDOW_DAYS, today: today2, recordRead: !!record, models };
}
function idsNeedingPresence(models, record) {
  if (!record) return [];
  const has = (id) => record.changes.some((c) => c.id === id) || (record.lanes ?? []).some((l) => l.id === id) || (record.observations ?? []).some((o) => o.id === id);
  return [...new Set(models.filter((m) => !idsOf(m).some(has)).flatMap(idsOf))];
}
function eventsLine(es) {
  const shown = es.slice(0, 3).map((e) => `${day2(e.date)} ${e.kinds.map((k) => WATCH_KIND_LABEL[k]).join(" + ")}`);
  return `${shown.join("; ")}${es.length > 3 ? `; +${es.length - 3} more` : ""}`;
}
function standingText(s2, c = (_k, x) => x) {
  const pinned = s2.models.filter((m) => m.pinned).length;
  const out = [];
  out.push(`  ${c("1", "Where you stand")}  ${s2.models.length} model${s2.models.length === 1 ? "" : "s"}, ${pinned} pinned to a commit  ${c("2", `record: ${s2.recordUrl.replace(/^https:\/\/www\./, "").replace(/\/index\.json$/, "/")} (daily since ${s2.recordStartsOn})`)}`);
  if (!s2.models.length) {
    out.push(`    ${c("2", "no Hugging Face model reference was found in these files")}`);
    return out;
  }
  if (!s2.recordRead) {
    out.push(`    ${c("33", "not checked")}: ${s2.models[0].reason}. Nothing about upstream changes is said below.`);
  }
  const rank = { changed: 0, unchanged: 1, "not-checked": 1 };
  const ordered = s2.models.map((m, i) => [m, i]).sort((x, y) => rank[x[0].status] - rank[y[0].status] || x[1] - y[1]).map(([m]) => m);
  for (const m of ordered.slice(0, STANDING_TEXT_MODELS)) {
    const sites = `${m.sites.slice(0, 2).join(", ")}${m.sites.length > 2 ? ` +${m.sites.length - 2}` : ""}`;
    const pin = m.pinned ? `@ ${m.pinned.slice(0, 12)}${m.mainMoved ? c("33", " (main has moved)") : m.mainMoved === false ? c("2", " (main is here)") : ""}` : c("33", "not pinned");
    out.push(`    ${c("1", m.id)} ${pin}  ${c("2", sites)}`);
    if (!s2.recordRead) continue;
    if (m.status === "not-checked") {
      out.push(`      ${c("33", "not checked")}: ${m.reason}`);
      continue;
    }
    const span = m.window.kind === "since-pin" ? `since the pin${m.window.from ? ` (${m.window.from})` : ""}` : `in the last ${m.window.days} days`;
    if (m.status === "unchanged") {
      const early = m.window.kind === "since-pin" && m.window.from && m.window.from < s2.recordStartsOn;
      out.push(`      ${c("32", "no recorded change")} ${span}${m.latest ? ` (latest ${m.latest})` : ""}; the daily record starts ${s2.recordStartsOn}${early ? ", earlier rows from Hub git history" : ""}`);
      continue;
    }
    const lead = m.pinned ? `${m.events.length} recorded change${m.events.length === 1 ? "" : "s"} ${span}` : `${m.events.length} recorded change${m.events.length === 1 ? "" : "s"} ${span}, which an unpinned load picks up`;
    out.push(`      ${c("33", lead)}: ${eventsLine(m.events)}`);
    if (m.page) out.push(`      ${c("2", m.page)}`);
  }
  if (s2.models.length > STANDING_TEXT_MODELS) out.push(`    ${c("2", `+${s2.models.length - STANDING_TEXT_MODELS} more model${s2.models.length - STANDING_TEXT_MODELS === 1 ? "" : "s"}: neurarch status --json lists every one`)}`);
  return out;
}

// src/utils/policy/modelAudit.ts
var STRIP = /^(OPENAI_|AZURE_OPENAI_)|^MODELAUDIT_TRIAGE_/;
function modelAuditEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (v != null && !STRIP.test(k)) out[k] = v;
  out.PROMPTFOO_DISABLE_TELEMETRY = "1";
  out.NO_ANALYTICS = "1";
  return out;
}
function modelAuditArgs(paths, opts) {
  return ["scan", "--format", "json", "--no-cache", "--timeout", String(Math.max(1, Math.round(opts.timeoutSeconds))), ...opts.triageFlag === false ? [] : ["--no-triage"], "--", ...paths];
}
function parseModelAuditJson(stdout) {
  const s2 = stdout.indexOf("{");
  const e = stdout.lastIndexOf("}");
  if (s2 < 0 || e <= s2) return null;
  try {
    const v = JSON.parse(stdout.slice(s2, e + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
var isObj2 = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var sevOf = (v) => typeof v === "string" ? v.toLowerCase().split(".").pop() : void 0;
var str3 = (v) => typeof v === "string" && v.trim() ? v.trim() : void 0;
function incompleteWhy(d, depth = 0) {
  if (!isObj2(d)) return null;
  const reasons = Array.isArray(d.scan_outcome_reasons) ? d.scan_outcome_reasons.filter((r) => typeof r === "string" && r) : typeof d.scan_outcome_reasons === "string" && d.scan_outcome_reasons ? [d.scan_outcome_reasons] : [];
  const reason = str3(d.scan_outcome_reason);
  const said = str3(d.scan_outcome_message);
  if (d.scan_outcome === "inconclusive" || d.analysis_incomplete === true || reason || reasons.length) {
    return said ?? ([reason, ...reasons].filter(Boolean).join(", ") || "analysis incomplete");
  }
  if (d.hidden_pickle_coverage === "inconclusive") return "a pickle hidden in raw tensor bytes could not be ruled out (hidden_pickle_coverage: inconclusive)";
  if (depth >= 4) return null;
  const nested = Array.isArray(d.findings) ? d.findings : isObj2(d.findings) ? [d.findings] : [];
  for (const f of nested) {
    const w = incompleteWhy(f, depth + 1) ?? (isObj2(f) ? incompleteWhy(f.details, depth + 1) : null);
    if (w) return w;
  }
  return null;
}
var runtimeVersionSkip = (r) => {
  const d = r.details;
  return sevOf(r.status) === "skipped" && isObj2(d) && d.runtime_version_known === false && d.runtime_cve_version_gate === "local_environment_only";
};
function readModelAuditReport(report, targets) {
  if (!isObj2(report)) return { findings: [], notChecked: ["ModelAudit gave no report that could be read, so nothing it checks was checked."], filesScanned: null };
  const byLongest = [...targets].sort((a, b) => b.path.length - a.path.length);
  const targetOf = (loc) => loc ? byLongest.find((t) => loc === t.path || loc.startsWith(t.path + " ") || loc.startsWith(t.path + ":") || loc.startsWith(t.path + "/") || loc.startsWith(t.path + "(")) : void 0;
  const where2 = (loc) => {
    const t = targetOf(loc);
    if (!t) return { file: loc ?? "an unnamed file" };
    const rest = loc.slice(t.path.length).replace(/^[:/]/, "").trim();
    const name = t.model ? `${t.model}@${(t.at ?? "").slice(0, 12)}: ${t.file}` : t.file;
    return { file: rest ? `${name} ${/^\(.*\)$/.test(rest) ? rest : `(${rest})`}` : name, model: t.model };
  };
  const locOf = (r) => str3(r.location) ?? (isObj2(r.details) ? str3(r.details.path) ?? str3(r.details.file) : void 0);
  const findings = [];
  const seen = /* @__PURE__ */ new Set();
  for (const r of Array.isArray(report.issues) ? report.issues : []) {
    if (!isObj2(r)) continue;
    const sev = sevOf(r.severity);
    if (sev !== "critical" && sev !== "warning") continue;
    const rule = str3(r.rule_code) ?? str3(r.type);
    const w = where2(locOf(r));
    const msg = str3(r.message) ?? "issue";
    const key = `${rule}|${msg}|${w.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ source: "modelaudit", lane: "security", severity: sev === "critical" ? "high" : "medium", kind: `modelaudit:${rule ?? "issue"}`, message: `ModelAudit${rule ? ` ${rule}` : ""}: ${msg} (${w.file})${str3(r.why) ? `. ${str3(r.why)}` : ""}`, file: w.file, ...w.model ? { model: w.model } : {}, ...rule ? { rule } : {} });
  }
  const notChecked = [];
  const gap = (file, why) => {
    const s2 = `ModelAudit could not fully check ${file}: ${why}.`.replace(/\.\.$/, ".");
    if (!notChecked.includes(s2)) notChecked.push(s2);
  };
  for (const list of [report.issues, report.checks]) for (const r of Array.isArray(list) ? list : []) {
    if (!isObj2(r) || runtimeVersionSkip(r)) continue;
    const why = incompleteWhy(r.details);
    if (why) gap(where2(locOf(r)).file, why);
  }
  if (isObj2(report.file_metadata)) for (const [p, m] of Object.entries(report.file_metadata)) {
    const why = incompleteWhy(m) ?? (isObj2(m) && m.scanner_reported_failure === true ? "its scanner reported a failure" : null);
    if (why) gap(where2(p).file, why);
  }
  if (report.success === false && !notChecked.length && !findings.length) notChecked.push("ModelAudit reported its scan as unsuccessful without naming the file; treat what it scans as not checked.");
  const filesScanned = typeof report.files_scanned === "number" ? report.files_scanned : null;
  if (filesScanned === 0 && targets.length) notChecked.push(`ModelAudit scanned none of the ${targets.length} file${targets.length === 1 ? "" : "s"} it was given.`);
  return { findings, notChecked, filesScanned };
}
var MODEL_ARTIFACT = /(\.(pkl|pickle|pt|pth|bin|ckpt|safetensors|gguf|ggml|onnx|h5|hdf5|keras|pb|tflite|joblib|dill|npy|npz|msgpack|flax|mar|nemo|pdparams|params|ptl|llamafile|7z)|(^|\/)(tokenizer_config\.json|chat_template\.jinja|chat_template\.json))$/i;
function hubCacheDir(env, home) {
  if (env.HF_HUB_CACHE) return env.HF_HUB_CACHE;
  if (env.HUGGINGFACE_HUB_CACHE) return env.HUGGINGFACE_HUB_CACHE;
  return `${env.HF_HOME ?? `${env.XDG_CACHE_HOME ?? `${home}/.cache`}/huggingface`}/hub`;
}
var hubRepoFolder = (id) => `models--${id.split("/").join("--")}`;
export {
  API_HOSTS,
  ARCHIVED_ENGINES,
  BASELINE_PATH,
  BENCHMARK_TOOLS,
  BUILTIN_PRESETS,
  CHANGE_FEEDS_URL,
  CHECKERS,
  CODE_MAP_FILES,
  DEFAULT_WAIVER_DAYS,
  ENGINE_RECORD_URL,
  GATE_BOM_PROPERTIES,
  GATE_OVERRIDE_REASON_MAX,
  GATE_RECORD_SCHEMA,
  GUIDELLM_REPORT_VERSIONS,
  HOST_LABEL,
  LEDGER_CSV_COLUMNS,
  LEDGER_EXPORT_CAP,
  LEDGER_RESULTS,
  LIVE_WINDOW_DAYS,
  MODEL_ARTIFACT,
  NIM_CONFIG_DOC,
  NIST_MAP,
  NO_REPO,
  OLLAMA_HUB_DOC,
  OLLAMA_IMPORT_DOC,
  PIN_RULE_META,
  POLICY_FILE_NAMES,
  POLICY_SCHEMA,
  RECORD_STARTS_ON,
  RENOVATE_PRESET_URL,
  RETIREMENT_RECORD_URL,
  RETIREMENT_SOURCES,
  RULE_RENAMES,
  SCHEMA_ID,
  STANDING_TEXT_MODELS,
  STANDING_WINDOW_DAYS,
  VLLM_WRAPPER_FIX,
  WATCH_KINDS,
  WATCH_KIND_LABEL,
  WATCH_LABEL,
  YAML_MODEL_KEYS,
  acceleratorsIn,
  adapterLayout,
  addDays,
  allLineHashes,
  anchorLine,
  apiModelRefs,
  apiRetirementFindings,
  archivedEngineFinding,
  archivedEnginesIn,
  assessAdapter,
  assessEngine,
  assessRef,
  attnRepoRefs,
  auditPack,
  auditPackReadme,
  benchmarkJoin,
  budgetFindings,
  buildGateRecord,
  buildSarif,
  buildStanding,
  cardMatches,
  changeKinds,
  changesPageFor,
  classifyEngineChange,
  codeChanged,
  codeMapFilesToRead,
  engineChangesSince,
  engineIn,
  envPairs,
  evaluate,
  familiesIn,
  familyOf,
  findingFingerprint,
  fixPythonCall,
  fixShellLine,
  fromChangeGate,
  fromDataFit,
  fromLayout,
  fromLint,
  fromPinCheck,
  fromServe,
  gateBom,
  gateLedgerRow,
  gateProcessExit,
  gateSubjectFromEnv,
  gateVerdict,
  globToRegExp,
  guidellmOutcome,
  hubCacheDir,
  hubCommitUrl,
  hubRepoFolder,
  idsNeedingPresence,
  inLedgerRange,
  isPinnedRevision,
  isValidDate,
  isoDate,
  keysFor,
  launchesIn,
  launchesNotModelledIn,
  ledgerCsv,
  ledgerCsvRecord,
  ledgerExportJson,
  ledgerViewOf,
  levelFor,
  lineHash,
  loadPolicy,
  loraModulePaths,
  manifestPinFix,
  matchWaiver,
  memoryFindings,
  mergeBaseline,
  mergeEvents,
  mergeRows,
  modelAuditArgs,
  modelAuditEnv,
  notModelledNotes,
  ollamaHubRef,
  outcomeRow,
  overrideBy,
  overrideReasonError,
  parseAnthropic,
  parseChangedLines,
  parseCount,
  parseEngineRelease,
  parseFailOn,
  parseInlineWaivers,
  parseLedgerRange,
  parseModelAuditJson,
  parseOpenAI,
  parsePolicyText,
  parsePresetRef,
  parseTinker,
  parseTogether,
  pinFileKind,
  pinSpelling,
  planIssue,
  pyStringConstants,
  pythonGateLaunches,
  readBaseline,
  readModelAuditReport,
  readPolicyDoc,
  recordedSince,
  refFileKind,
  releaseVersion,
  remoteCodeOf,
  renderPolicyText,
  resolveCard,
  resolveGateSubject,
  resolveWaivers,
  retirementFindings,
  retirementsFor,
  scanAdapterConfig,
  scanBom,
  scanConfigJson,
  scanEnvModels,
  scanExitCode,
  scanManifestModels,
  scanModelRefs,
  scanModelfile,
  scanNimModels,
  scanNotebook,
  scanOciModelRefs,
  scanPins,
  scanPython,
  scanShell,
  scanYaml,
  shellCommands,
  sortEvents,
  stableHash,
  standingText,
  today,
  versionBefore,
  waiverKey,
  watchEvents,
  watchExitCode,
  watchIssueBody,
  watchIssueTitle,
  watchMarker,
  weightFormat,
  whatIsLive,
  whatIsLiveText,
  withCodeMaps,
  withOverride,
  yamlExecArray
};
