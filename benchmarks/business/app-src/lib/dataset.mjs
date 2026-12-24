// @ts-check
// Deterministic e-commerce data, shared by the app and by the mock upstream (backend/server.mjs).
//
// Every entity is generated from a PRNG seeded with its own kind and id, so it does not depend on
// which entities were generated before it, nor on the time or the process. Collections are built on
// first use and kept. No I/O, no platform APIs: this file runs in Node, workerd and the browser.

/** @typedef {import("./types").CategorySlug} CategorySlug */
/** @typedef {import("./types").ProductSummary} ProductSummary */
/** @typedef {import("./types").ListingSort} ListingSort */

export const PRODUCT_COUNT = 2000;
export const REVIEWS_PER_PRODUCT = 20;
export const RELATED_PER_PRODUCT = 8;
export const PAGE_SIZE = 48;
export const USER_COUNT = 10_000;

/** @type {readonly ListingSort[]} */
export const LISTING_SORTS = ["featured", "price", "price-desc", "rating", "newest"];
/** @type {readonly import("./types").WidgetName[]} */
export const WIDGET_NAMES = ["revenue", "orders", "traffic", "alerts"];

// The newest timestamp in the dataset. Never the current time, so that output is reproducible.
const EPOCH = Date.UTC(2026, 10, 30, 12);
const DAY = 86_400_000;

// --- Random numbers -------------------------------------------------------------------------

/** mulberry32: a 32-bit PRNG that returns floats in [0, 1). */
function random(/** @type {number} */ seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over `kind`, mixed with `id`. */
function seedFor(/** @type {string} */ kind, /** @type {number} */ id) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < kind.length; i++) {
    hash = Math.imul(hash ^ kind.charCodeAt(i), 0x01000193);
  }
  return Math.imul(hash ^ id, 0x9e3779b1) ^ (id << 7);
}

function dice(/** @type {string} */ kind, /** @type {number} */ id) {
  const next = random(seedFor(kind, id));
  return {
    next,
    /** An integer from `min` to `max`, both included. */
    int: (/** @type {number} */ min, /** @type {number} */ max) =>
      min + Math.floor(next() * (max - min + 1)),
    chance: (/** @type {number} */ probability) => next() < probability,
    /** @template T @param {readonly T[]} list @returns {T} */
    pick: (list) => list[Math.floor(next() * list.length)],
    /** `count` different members of `list`. @template T @param {readonly T[]} list @param {number} count @returns {T[]} */
    sample: (list, count) => {
      const pool = [...list];
      const taken = [];
      while (taken.length < count && pool.length > 0) {
        taken.push(pool.splice(Math.floor(next() * pool.length), 1)[0]);
      }
      return taken;
    },
  };
}

const iso = (/** @type {number} */ time) => new Date(time).toISOString();
const slugify = (/** @type {string} */ text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** @template T @param {() => T} create @returns {() => T} */
function lazy(create) {
  /** @type {{ value: T } | undefined} */
  let cell;
  return () => (cell ??= { value: create() }).value;
}

// --- Vocabulary -----------------------------------------------------------------------------

const BRANDS = [
  "Northpeak",
  "Alder & Finch",
  "Kestrel",
  "Hollowtree",
  "Meridian",
  "Strand",
  "Oakline",
  "Velora",
  "Tarn Supply",
  "Copperfield",
  "Lumen Works",
  "Fjordway",
  "Brightwater",
  "Pinecrest",
];
const LINES = [
  "Trailblazer",
  "Summit",
  "Harbor",
  "Drift",
  "Cascade",
  "Ember",
  "Atlas",
  "Juniper",
  "Solstice",
  "Ridgeline",
  "Tidal",
  "Wander",
  "Beacon",
  "Sierra",
  "Nimbus",
  "Foundry",
  "Orchard",
  "Compass",
  "Granite",
  "Voyager",
  "Willow",
  "Arcadia",
  "Meadow",
  "Pioneer",
  "Lark",
];
const COLORS = [
  "Black",
  "Slate",
  "Ivory",
  "Forest",
  "Navy",
  "Rust",
  "Sand",
  "Burgundy",
  "Sky",
  "Olive",
];

/**
 * What each category sells: product nouns, the price range in dollars, sizes and spec sheet. The
 * last word of a material is part of product names, so it is unique in its category.
 * @type {Record<CategorySlug, {
 *   name: string, description: string, nouns: string[], price: [number, number], sizes: string[],
 *   materials: string[], specs: [string, string[]][], uses: string[],
 * }>}
 */
const CATALOG = {
  shoes: {
    name: "Shoes",
    description:
      "Running shoes, trail shoes and everyday trainers, tested on real roads by people who run them.",
    nouns: [
      "Running Shoe",
      "Trail Shoe",
      "Walking Shoe",
      "Court Shoe",
      "Slip-On Shoe",
      "Hiking Shoe",
    ],
    price: [54, 219],
    sizes: ["7", "8", "9", "10", "11", "12"],
    materials: ["engineered mesh", "full-grain leather", "recycled knit", "waxed canvas"],
    specs: [
      ["Drop", ["4 mm", "6 mm", "8 mm", "10 mm"]],
      ["Weight", ["212 g", "238 g", "265 g", "301 g"]],
      ["Outsole", ["Carbon rubber", "Blown rubber", "Vibram Megagrip"]],
      ["Midsole", ["EVA foam", "PEBA foam", "Dual-density EVA"]],
    ],
    uses: ["long runs", "wet trails", "a day on your feet", "tempo sessions"],
  },
  jackets: {
    name: "Jackets",
    description:
      "Shells, insulated layers and rainwear for commutes, summits and everything between.",
    nouns: ["Rain Jacket", "Down Jacket", "Softshell", "Field Jacket", "Windbreaker"],
    price: [79, 429],
    sizes: ["XS", "S", "M", "L", "XL"],
    materials: ["3-layer ripstop", "recycled polyester", "merino wool", "waxed cotton"],
    specs: [
      ["Waterproofing", ["10,000 mm", "15,000 mm", "20,000 mm"]],
      ["Insulation", ["700-fill down", "Synthetic, 60 g", "None"]],
      ["Weight", ["310 g", "420 g", "560 g"]],
      ["Pockets", ["3", "4", "6"]],
    ],
    uses: ["sudden downpours", "cold mornings", "ridge walks", "the bike ride to work"],
  },
  backpacks: {
    name: "Backpacks",
    description:
      "Daypacks, travel packs and laptop bags with harnesses that disappear on your back.",
    nouns: ["Daypack", "Travel Pack", "Roll-Top Backpack", "Laptop Backpack", "Hiking Pack"],
    price: [49, 289],
    sizes: ["18 L", "24 L", "32 L", "45 L"],
    materials: ["420D nylon", "recycled sailcloth", "Cordura", "waxed canvas"],
    specs: [
      ["Laptop sleeve", ["Up to 14 in", "Up to 16 in", "None"]],
      ["Weight", ["640 g", "890 g", "1.2 kg"]],
      ["Back panel", ["Ventilated mesh", "Moulded foam", "Aluminium frame"]],
      ["Warranty", ["5 years", "10 years", "Lifetime"]],
    ],
    uses: ["weekends away", "carry-on travel", "the daily commute", "long day hikes"],
  },
  headphones: {
    name: "Headphones",
    description: "Wireless, wired and studio headphones, each measured on the same test rig.",
    nouns: [
      "Wireless Headphones",
      "Studio Headphones",
      "In-Ear Monitors",
      "Noise-Cancelling Earbuds",
    ],
    price: [39, 549],
    sizes: ["One size"],
    materials: ["anodised aluminium", "matte polycarbonate", "protein leather", "oiled walnut"],
    specs: [
      ["Driver", ["10 mm dynamic", "40 mm dynamic", "Planar magnetic"]],
      ["Battery", ["24 h", "38 h", "60 h"]],
      ["Codec", ["AAC, SBC", "LDAC, AAC", "aptX Adaptive"]],
      ["Weight", ["5.4 g each", "248 g", "310 g"]],
    ],
    uses: ["open-plan offices", "long flights", "late-night mixing", "the gym"],
  },
  watches: {
    name: "Watches",
    description: "Automatic, quartz and field watches that are easy to read and easy to service.",
    nouns: ["Field Watch", "Dive Watch", "Chronograph", "Automatic Watch", "Dress Watch"],
    price: [119, 899],
    sizes: ["36 mm", "38 mm", "40 mm", "42 mm"],
    materials: ["316L steel", "grade 2 titanium", "bronze", "ceramic"],
    specs: [
      ["Movement", ["Automatic", "Quartz", "Hand-wound"]],
      ["Water resistance", ["50 m", "100 m", "200 m"]],
      ["Crystal", ["Sapphire", "Hardened mineral"]],
      ["Lug width", ["18 mm", "20 mm", "22 mm"]],
    ],
    uses: ["everyday wear", "weekend dives", "the boardroom", "field work"],
  },
  cookware: {
    name: "Cookware",
    description:
      "Pans, pots and casseroles that restaurants buy twice, at a price that home cooks can justify.",
    nouns: ["Skillet", "Saucepan", "Dutch Oven", "Stockpot", "Frying Pan"],
    price: [29, 389],
    sizes: ["20 cm", "24 cm", "28 cm", "30 cm"],
    materials: ["seasoned iron", "stainless steel", "tin-lined copper", "vitreous enamel"],
    specs: [
      ["Hob", ["All, including induction", "Gas and electric"]],
      ["Oven safe", ["230 C", "260 C", "No limit"]],
      ["Weight", ["1.1 kg", "1.9 kg", "3.4 kg"]],
      ["Dishwasher safe", ["Yes", "No"]],
    ],
    uses: ["weeknight dinners", "slow braises", "a proper sear", "Sunday baking"],
  },
  lamps: {
    name: "Lamps",
    description: "Desk, floor and table lamps with warm, flicker-free light and dimmers that work.",
    nouns: ["Desk Lamp", "Floor Lamp", "Table Lamp", "Pendant Lamp", "Reading Lamp"],
    price: [35, 459],
    sizes: ["Small", "Medium", "Large"],
    materials: ["brushed brass", "powder-coated steel", "hand-blown glass", "solid oak"],
    specs: [
      ["Colour temperature", ["2,700 K", "3,000 K", "Tunable, 2,200-4,000 K"]],
      ["Output", ["450 lm", "800 lm", "1,100 lm"]],
      ["Dimmer", ["Stepless", "3 steps", "None"]],
      ["Cable", ["1.8 m", "2.5 m"]],
    ],
    uses: ["late reading", "a dark corner", "focused desk work", "a long dinner table"],
  },
  bikes: {
    name: "Bikes",
    description: "City, gravel and electric bikes, built and tuned by a mechanic before they ship.",
    nouns: ["City Bike", "Gravel Bike", "Electric Bike", "Road Bike", "Folding Bike"],
    price: [399, 3899],
    sizes: ["S", "M", "L", "XL"],
    materials: ["6061 aluminium", "chromoly steel", "monocoque carbon", "butted titanium"],
    specs: [
      ["Gears", ["1x11", "2x12", "Internal hub, 8-speed"]],
      ["Brakes", ["Hydraulic disc", "Mechanical disc", "Rim"]],
      ["Weight", ["8.9 kg", "11.4 kg", "19.8 kg"]],
      ["Max tyre", ["32 mm", "45 mm", "50 mm"]],
    ],
    uses: ["the school run", "gravel weekends", "a hilly commute", "small apartments"],
  },
};

/** @type {readonly CategorySlug[]} */
export const CATEGORY_SLUGS = /** @type {CategorySlug[]} */ (Object.keys(CATALOG));

/** @type {readonly import("./types").Category[]} */
export const CATEGORIES = CATEGORY_SLUGS.map((slug) => ({
  slug,
  name: CATALOG[slug].name,
  description: CATALOG[slug].description,
}));

const FIRST_NAMES = [
  "Amara",
  "Ben",
  "Chloe",
  "Daniel",
  "Elena",
  "Felix",
  "Grace",
  "Hassan",
  "Ingrid",
  "Jonas",
  "Keiko",
  "Liam",
  "Maya",
  "Noah",
  "Olivia",
  "Priya",
  "Quentin",
  "Rosa",
  "Samuel",
  "Tessa",
  "Umar",
  "Valentina",
  "Wei",
  "Ximena",
  "Yusuf",
  "Zoe",
];
const LAST_NAMES = [
  "Adeyemi",
  "Baker",
  "Castillo",
  "Dubois",
  "Eriksen",
  "Fischer",
  "Garcia",
  "Hughes",
  "Ivanova",
  "Jensen",
  "Kaur",
  "Lindqvist",
  "Moreau",
  "Nakamura",
  "O'Brien",
  "Patel",
  "Quinn",
  "Rossi",
  "Schmidt",
  "Tanaka",
  "Ueda",
  "Vargas",
  "Walker",
  "Xu",
  "Yilmaz",
  "Zhang",
];
const CITIES = [
  ["Portland", "OR", "97205"],
  ["Austin", "TX", "78701"],
  ["Denver", "CO", "80202"],
  ["Chicago", "IL", "60607"],
  ["Seattle", "WA", "98101"],
  ["Boston", "MA", "02116"],
  ["Atlanta", "GA", "30303"],
  ["Oakland", "CA", "94607"],
  ["Madison", "WI", "53703"],
  ["Raleigh", "NC", "27601"],
];
const STREETS = ["Maple St", "Harbor Ave", "Juniper Ln", "Canal Rd", "Lincoln Blvd", "Orchard Way"];

const REVIEW_TITLES = [
  ["Would not buy again", "Disappointing", "Returned it"],
  ["Not for me", "Expected better", "Falls short"],
  ["Does the job", "Fine for the price", "Good, not great"],
  ["Very happy with it", "Better than I expected", "Solid choice"],
  ["Worth every penny", "Best I have owned", "Exactly what I needed"],
];
const REVIEW_OPENERS = [
  "It arrived with a loose seam and support took a week to answer.",
  "The finish is nice, but it does not hold up to daily use.",
  "I have used it for about a month and it is holding up fine.",
  "I bought this to replace one that lasted six years, and so far it feels better made.",
  "I did a lot of research before I bought this, and I am glad that I did.",
];
const REVIEW_DETAILS = [
  "Sizing is true to the chart.",
  "The colour is a little darker than in the photos.",
  "Delivery took two days and the packaging was plastic-free.",
  "My partner liked it so much that we ordered a second one.",
  "Setup took five minutes and the instructions were clear.",
  "It is lighter than it looks, which helps on longer days.",
  "I would like a longer warranty at this price.",
  "Customer service answered my question within the hour.",
];

const REASONS = [
  "Often bought together",
  "Same collection",
  "Popular in this category",
  "Similar price",
];

// --- Products -------------------------------------------------------------------------------

/** The last word of a material, capitalised: "recycled knit" is "Knit". */
function lastWord(/** @type {string} */ material) {
  const word = material.slice(material.lastIndexOf(" ") + 1);
  return word[0].toUpperCase() + word.slice(1);
}

/** @returns {ProductSummary} */
function makeSummary(/** @type {number} */ id) {
  const d = dice("product", id);
  // Round-robin, so every category has the same number of products and each listing has pages.
  const category = CATEGORY_SLUGS[(id - 1) % CATEGORY_SLUGS.length];
  const { nouns, price, materials } = CATALOG[category];
  const brand = d.pick(BRANDS);
  const name = `${d.pick(LINES)} ${lastWord(d.pick(materials))} ${d.pick(nouns)}`;
  // Skewed to the cheap end of the range, as real catalogues are.
  const dollars = price[0] + Math.round((price[1] - price[0]) * d.next() ** 1.8);
  const priceCents = dollars * 100 - d.pick([1, 5, 100]);
  const onSale = d.chance(0.22);
  const stock = d.chance(0.06) ? 0 : d.int(1, 240);
  return {
    id,
    slug: `${slugify(name)}-${id}`,
    sku: `${category.slice(0, 3).toUpperCase()}-${String(id).padStart(5, "0")}`,
    name,
    brand,
    category,
    priceCents,
    compareAtCents: onSale
      ? Math.round((priceCents * d.pick([1.15, 1.25, 1.4])) / 100) * 100 - 1
      : null,
    currency: "USD",
    rating: Math.round((3.2 + 1.8 * d.next() ** 0.6) * 10) / 10,
    reviewCount: d.int(3, 1800),
    stock,
    badge: onSale
      ? "sale"
      : stock > 0 && stock < 12
        ? "low-stock"
        : d.chance(0.12)
          ? "bestseller"
          : d.chance(0.1)
            ? "new"
            : null,
    colors: d.sample(COLORS, d.int(2, 5)),
    image: `/images/products/${category}.svg`,
    createdAt: iso(EPOCH - d.int(1, 900) * DAY - d.int(0, DAY - 1)),
  };
}

/** All 2,000 products, in order of id. */
export const getProducts = lazy(() =>
  Array.from({ length: PRODUCT_COUNT }, (_, index) => makeSummary(index + 1)),
);

/** @returns {ProductSummary | undefined} */
export function getProductSummary(/** @type {number} */ id) {
  return Number.isInteger(id) ? getProducts()[id - 1] : undefined;
}

/** @type {Map<number, import("./types").Product>} */
const details = new Map();

/** @returns {import("./types").Product | undefined} */
export function getProduct(/** @type {number} */ id) {
  const known = details.get(id);
  if (known) return known;
  const summary = getProductSummary(id);
  if (!summary) return undefined;

  const d = dice("detail", id);
  const { specs, sizes, uses, materials } = CATALOG[summary.category];
  const [use, otherUse] = d.sample(uses, 2);
  const named = materials.find((text) => summary.name.includes(lastWord(text)));
  const material = named ?? materials[0];
  const product = {
    ...summary,
    description:
      `The ${summary.name} is built for ${use}. ${summary.brand} makes it from ${material} in small ` +
      `batches and checks every one by hand before it leaves the workshop. We tested it for ` +
      `${d.int(6, 40)} weeks, and it still looked new at the end. It also works well for ` +
      `${otherUse}, which is why it is one of the products that our own team buys most. If ` +
      `something breaks, we repair it for the cost of the parts.`,
    highlights: [
      `Made from ${material}`,
      `Tested for ${use}`,
      `Free repairs for ${d.int(2, 5)} years`,
      "Ships in recyclable packaging",
    ],
    specs: [
      ...specs.map(([label, values]) => ({ label, value: d.pick(values) })),
      { label: "Material", value: material },
      { label: "Made in", value: d.pick(["Portugal", "Japan", "Vietnam", "USA", "Italy"]) },
    ],
    variants: summary.colors.slice(0, 2).flatMap((color) =>
      sizes.slice(0, 3).map((size) => ({
        sku: `${summary.sku}-${color.slice(0, 3).toUpperCase()}-${slugify(size).toUpperCase()}`,
        color,
        size,
        priceCents: summary.priceCents,
        stock: summary.stock === 0 ? 0 : d.int(0, 40),
      })),
    ),
    shipping: {
      freeOverCents: 7500,
      estimate: d.pick(["1-2 business days", "2-4 business days", "3-5 business days"]),
      returnsDays: 60,
    },
  };
  details.set(id, product);
  return product;
}

/** @returns {import("./types").ProductReviews | undefined} */
export function getReviews(/** @type {number} */ productId) {
  const product = getProductSummary(productId);
  if (!product) return undefined;
  const d = dice("reviews", productId);
  let age = d.int(0, 5);
  const items = Array.from({ length: REVIEWS_PER_PRODUCT }, (_, index) => {
    const rating = Math.min(5, Math.max(1, Math.round(product.rating + (d.next() - 0.6) * 2.4)));
    age += d.int(1, 12);
    return {
      id: productId * 100 + index,
      productId,
      author: `${d.pick(FIRST_NAMES)} ${d.pick(LAST_NAMES)[0]}.`,
      rating,
      title: d.pick(REVIEW_TITLES[rating - 1]),
      body: [REVIEW_OPENERS[rating - 1], ...d.sample(REVIEW_DETAILS, d.int(1, 3))].join(" "),
      verified: d.chance(0.85),
      helpful: Math.floor(48 * d.next() ** 3),
      createdAt: iso(EPOCH - age * DAY - d.int(0, DAY - 1)),
    };
  });
  // Shares of 5 to 1 stars, scaled to the product's review count; 5 stars takes the remainder.
  const total = product.reviewCount;
  const four = Math.round(total * (0.18 + 0.1 * d.next()));
  const three = Math.round(total * 0.08 * d.next());
  const two = Math.round(total * 0.04 * d.next());
  const one = Math.round(total * 0.05 * d.next());
  return {
    productId,
    average: product.rating,
    total,
    histogram: [total - four - three - two - one, four, three, two, one],
    items,
  };
}

/** @returns {import("./types").RelatedProducts | undefined} */
export function getRelated(/** @type {number} */ productId) {
  const product = getProductSummary(productId);
  if (!product) return undefined;
  const d = dice("related", productId);
  const candidates = getCategoryProducts(product.category);
  const items = [];
  const seen = new Set([productId]);
  while (items.length < RELATED_PER_PRODUCT) {
    const candidate = d.pick(candidates);
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    items.push({ ...candidate, reason: d.pick(REASONS) });
  }
  return { productId, items };
}

// --- Category listings ----------------------------------------------------------------------

/** @type {Map<CategorySlug, ProductSummary[]>} */
const byCategory = new Map();

function getCategoryProducts(/** @type {CategorySlug} */ slug) {
  let products = byCategory.get(slug);
  if (!products) {
    products = getProducts().filter((product) => product.category === slug);
    byCategory.set(slug, products);
  }
  return products;
}

/** @type {Record<ListingSort, (a: ProductSummary, b: ProductSummary) => number>} */
const COMPARE = {
  featured: (a, b) => b.reviewCount * b.rating - a.reviewCount * a.rating || a.id - b.id,
  price: (a, b) => a.priceCents - b.priceCents || a.id - b.id,
  "price-desc": (a, b) => b.priceCents - a.priceCents || a.id - b.id,
  rating: (a, b) => b.rating - a.rating || b.reviewCount - a.reviewCount || a.id - b.id,
  newest: (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id - b.id),
};

function countBy(/** @type {string[]} */ values) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}

/**
 * @param {string} slug
 * @param {{ page?: number, sort?: string }} [options]
 * @returns {import("./types").CategoryListing | undefined}
 */
export function getCategoryListing(slug, { page = 1, sort = "featured" } = {}) {
  const category = CATEGORIES.find((candidate) => candidate.slug === slug);
  if (!category) return undefined;
  const order = LISTING_SORTS.find((candidate) => candidate === sort) ?? "featured";
  const sorted = [...getCategoryProducts(category.slug)].sort(COMPARE[order]);
  const pageCount = Math.ceil(sorted.length / PAGE_SIZE);
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount);
  const prices = sorted.map((product) => product.priceCents);
  return {
    category,
    sort: order,
    page: current,
    pageSize: PAGE_SIZE,
    pageCount,
    total: sorted.length,
    facets: {
      brands: countBy(sorted.map((product) => product.brand)),
      colors: countBy(sorted.flatMap((product) => product.colors)),
      priceCents: { min: Math.min(...prices), max: Math.max(...prices) },
    },
    items: sorted.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE),
  };
}

// --- Users, widgets, orders -----------------------------------------------------------------

function person(/** @type {ReturnType<typeof dice>} */ d) {
  const first = d.pick(FIRST_NAMES);
  const last = d.pick(LAST_NAMES);
  return { name: `${first} ${last}`, handle: `${first}.${last.replace(/\W/g, "")}`.toLowerCase() };
}

/** @returns {import("./types").User | undefined} */
export function getUser(/** @type {number} */ id) {
  if (!Number.isInteger(id) || id < 1 || id > USER_COUNT) return undefined;
  const d = dice("user", id);
  const { name, handle } = person(d);
  const [city, region, postalCode] = d.pick(CITIES);
  return {
    id,
    name,
    email: `${handle}${id}@example.com`,
    tier: d.pick(["free", "free", "plus", "pro"]),
    phone: `+1 555 01${String(d.int(0, 99)).padStart(2, "0")}`,
    memberSince: iso(EPOCH - d.int(30, 2600) * DAY),
    loyaltyPoints: d.int(0, 24_000),
    address: {
      line1: `${d.int(10, 999)} ${d.pick(STREETS)}`,
      city,
      region,
      postalCode,
      country: "US",
    },
    preferences: {
      newsletter: d.chance(0.5),
      smsAlerts: d.chance(0.3),
      currency: "USD",
      language: "en-US",
    },
    recentOrderIds: Array.from({ length: 5 }, () => d.int(1, 50_000)).sort((a, b) => b - a),
  };
}

/** @type {Record<import("./types").WidgetName, [title: string, unit: string, base: number, labels: string[]]>} */
const WIDGETS = {
  revenue: [
    "Net revenue",
    "USD",
    48_200,
    ["Online store", "Marketplace", "Wholesale", "Gift cards"],
  ],
  orders: ["Orders", "orders", 612, ["Paid", "Packed", "Shipped", "Refunded"]],
  traffic: ["Sessions", "sessions", 21_400, ["Search", "Direct", "Email", "Social"]],
  alerts: [
    "Open alerts",
    "alerts",
    14,
    ["Low stock", "Late shipment", "Payment retry", "Fraud review"],
  ],
};

/** @returns {import("./types").Widget | undefined} */
export function getWidget(/** @type {string} */ name) {
  const key = WIDGET_NAMES.find((candidate) => candidate === name);
  if (!key) return undefined;
  const [title, unit, base, labels] = WIDGETS[key];
  const d = dice(`widget:${key}`, 1);
  const series = Array.from({ length: 21 }, (_, index) => ({
    date: iso(EPOCH - (20 - index) * DAY).slice(0, 10),
    value: Math.round(base * (0.8 + 0.5 * d.next())),
  }));
  const value = series[20].value;
  const previousValue = series[13].value;
  return {
    name: key,
    title,
    unit,
    value,
    previousValue,
    changePercent: Math.round(((value - previousValue) / previousValue) * 1000) / 10,
    series,
    breakdown: labels.map((label) => ({
      label,
      value: Math.round(value * (0.1 + 0.3 * d.next())),
    })),
  };
}

/**
 * The order row with this id, counted from 1. Not kept: the CSV export makes its rows as it goes.
 * @returns {import("./types").OrderRow}
 */
export function makeOrderRow(/** @type {number} */ id) {
  const d = dice("order", id);
  const { name, handle } = person(d);
  const payment = d.pick(
    /** @type {const} */ (["paid", "paid", "paid", "paid", "pending", "refunded", "failed"]),
  );
  return {
    id: 100_000 + id,
    customer: name,
    email: `${handle}@example.com`,
    placedAt: iso(EPOCH - id * 47_000 - d.int(0, 40_000)),
    items: d.int(1, 9),
    totalCents: d.int(1_900, 84_000),
    payment,
    fulfillment:
      payment === "paid"
        ? d.pick(/** @type {const} */ (["unfulfilled", "packed", "shipped", "delivered"]))
        : payment === "refunded"
          ? "returned"
          : "unfulfilled",
  };
}

/** @type {import("./types").OrderRow[]} */
const orderRows = [];

/** The `count` newest orders, for the admin table. */
export function getOrderRows(/** @type {number} */ count) {
  while (orderRows.length < count) orderRows.push(makeOrderRow(orderRows.length + 1));
  return orderRows.slice(0, count);
}

// --- CMS article ----------------------------------------------------------------------------

const FENCE = "```";

/** Prose for the article, four paragraphs per section, ordered by the slug. */
const PARAGRAPHS = [
  "Most teams do not have a performance problem. They have a *measurement* problem. The dashboard says that the median page takes 400 ms, the support queue says that checkout is slow, and nobody can say which one is wrong. Before you change anything, write down **what you measure**, **where you measure it** and **what number would make you stop**.",
  "The first version did everything in the request path. It loaded the product, its reviews and its related items one after another, and each call waited for the one before it. That is the easiest code to write and to read, and it is the slowest to run: the user pays for the *sum* of the calls instead of the longest one.",
  "Caching hides a slow query until the cache is cold, and the cache is always cold at the worst moment: after a deploy, after an eviction, or at 9:00 when everybody arrives. We treat the uncached path as the product and the cache as a discount. If the uncached path is not acceptable, the cache does not make it acceptable. It only makes the failures harder to reproduce.",
  "There is a second cost that a benchmark does not show. Every cache needs an owner who knows when an entry may be wrong and for how long. We now write that next to the code, in one sentence, and we do not merge a cache without it. It is a small rule, and it removed a whole category of support tickets.",
  "Streaming changed how we think about slow dependencies. The page shell needs no data, so it can leave the server at once. The recommendations need a service that takes 150 ms on a good day, so they arrive later and fill their place in the layout. The total time is the same. The time until the page is *useful* is not.",
  "Databases are fast when you ask them for what they are good at. An index that matches the `ORDER BY` turned our worst query from a sort of every row into a read of fifty. It took one line of SQL and a review, and it was worth more than the three weeks that we had planned for a new service.",
  "We also learned to be careful with averages. An average hides the slow tail, and the slow tail is where your best customers are: they have the most orders, the longest history and the largest carts. Look at the 95th and 99th percentile, and look at them *per route*. One slow admin page must not hide behind a fast landing page.",
  "None of this is new, and that is the point. The work was not to find a clever trick. The work was to look at one request from start to end, to remove what it did not need, and to do the rest at the same time where that was possible. Then we did it again for the next route.",
  "If you want to try this at home, start with your busiest route and a piece of paper. Draw a line for every call that it makes. If the lines are stacked like stairs, you have found your first improvement. If they start together, look at the longest one and ask why it is so long.",
  "Finally, keep the numbers. We store the result of every load test next to the commit that it measured. When somebody asks whether a change made things slower, we can answer in a minute, and we can answer without an opinion. That has done more for our culture than any all-hands presentation.",
  "The hardest part was to agree on the test. Two engineers with two laptops had two different answers, and both were right for their own machine. We moved the load test to a dedicated host, pinned the server to one core and the load generator to another, and ran every variant three times. After that, the discussions were about the code and not about the numbers.",
  "Rendering has a cost too, and it is easy to miss because it is not in any trace. A table with five hundred rows and eight columns is four thousand cells, and each cell is an element that somebody has to create, serialise and send. If the page is slow and the database is not, count the elements before you look for a clever fix.",
  "We removed more code than we added. The old listing page had a client-side store, a normalised cache and three layers of selectors, all to show forty-eight cards that did not change while the customer looked at them. The new one is a server component and one small button. It ships **a quarter of the JavaScript**, and new colleagues understand it on their first day.",
  "Authentication deserves its own budget. Verifying a signed token takes a fraction of a millisecond, while asking the session service takes a network round trip and adds a dependency that can fail. We verify the token at the edge of the application, pass the user id on in a header, and load the full profile only on the pages that show it.",
  "Be honest about what you did not fix. Search is still slower than we want, and the export of the full order history still takes several seconds. Both are on the list, and both have a number next to them. A public list of known slow routes is uncomfortable for a week, and after that it is the most useful page in the wiki.",
  "Retries can turn a small problem into a large one. When the recommendation service slowed down, every client tried three times, and the service received three times the traffic at the moment when it could handle it least. We now give each request one deadline that all of its calls share. When the deadline has passed, the page renders without the slow part.",
  "The network is part of the application. A page that needs six round trips is slow on a train, however fast the server is. We inlined the critical CSS, dropped two web fonts and stopped loading the chat widget before somebody asks for it. None of these changes touched the server, and together they were as large as the whole backend project.",
  "Compression is a trade between CPU time and bytes, and the right answer depends on the route. A long HTML table compresses to a tenth of its size, so it is worth the effort. A small JSON answer of three hundred bytes does not get smaller in any way that a customer can notice, so we send it as it is and keep the CPU time for requests that need it.",
  "We also changed who gets the alert. A slow route used to page the platform team, who then asked the product team what the route does. Now each route has an owner in the same file as its code, and the owner gets the alert with the trace attached. The median time to a fix went from two days to three hours, and nobody had to work harder for it.",
  "Do not start with the framework. Teams like to compare frameworks because the comparison feels productive, but in our store the framework was never the longest line on the paper. It was a missing index, a sequential fetch, or an image of four megabytes. Fix those first. Then measure the framework, with your own pages and your own data.",
];

const CODE_BLOCKS = [
  `${FENCE}ts
import { cache } from "react";

type Product = { id: number; name: string; priceCents: number };
type Review = { id: number; rating: number; title: string; body: string };

class NotFoundError extends Error {
  readonly status = 404;
}

/** One deadline for the whole page: the calls share the signal, and nothing outlives it. */
const deadline = cache(() => AbortSignal.timeout(2_000));

async function getJson<T>(path: string): Promise<T | null> {
  const response = await fetch(new URL(path, process.env.CATALOG_URL), {
    headers: { accept: "application/json" },
    signal: deadline(),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(\`\${path} answered \${response.status}\`);
  }
  return (await response.json()) as T;
}

/** Loads everything that the product page needs, all at the same time. */
export const loadProductPage = cache(async (id: number) => {
  const [product, reviews, related] = await Promise.all([
    getJson<Product>(\`/products/\${id}\`),
    getJson<Review[]>(\`/products/\${id}/reviews\`),
    getJson<Product[]>(\`/products/\${id}/related\`),
  ]);
  if (product === null) {
    throw new NotFoundError(\`No product \${id}\`);
  }
  return { product, reviews, related };
});
${FENCE}`,
  `${FENCE}sql
-- The index has the same order as the query, so Postgres reads 50 rows and stops.
CREATE INDEX CONCURRENTLY orders_user_created_idx
  ON orders (user_id, created_at DESC);

SELECT o.id, o.status, o.total_cents, count(i.id) AS item_count
FROM orders AS o
JOIN order_items AS i ON i.order_id = o.id
WHERE o.user_id = $1
GROUP BY o.id
ORDER BY o.created_at DESC
LIMIT 50;

-- Before: Sort (cost=9120.44..9245.44), 41 ms. After: Index Scan, 0.6 ms.
EXPLAIN (ANALYZE, BUFFERS)
SELECT sum(total_cents) FILTER (WHERE status <> 'refunded') AS lifetime_cents
FROM orders
WHERE user_id = 42 AND created_at >= now() - interval '365 days';
${FENCE}`,
  `${FENCE}tsx
import { Suspense } from "react";
import { loadProductPage } from "./load-product-page";

async function Recommendations({ params }: { params: Promise<{ id: string }> }) {
  const { related } = await loadProductPage(Number((await params).id));
  if (!related?.length) return null;
  return (
    <ul className="grid">
      {related.map((product) => (
        <li key={product.id}>
          <a href={\`/products/\${product.id}\`}>{product.name}</a>
          <strong>\${(product.priceCents / 100).toFixed(2)}</strong>
        </li>
      ))}
    </ul>
  );
}

export default function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main className="product">
      <Suspense fallback={<ProductSkeleton />}>
        <ProductDetails params={params} />
      </Suspense>
      <Suspense fallback={<p aria-busy="true">Loading recommendations...</p>}>
        <Recommendations params={params} />
      </Suspense>
    </main>
  );
}
${FENCE}`,
  `${FENCE}bash
#!/usr/bin/env bash
set -euo pipefail

# Warm up first: the first requests measure the compiler, not the application.
URL="\${1:?usage: load.sh <url>}"
for round in 1 2 3; do
  echo "round $round"
  wrk --threads 1 --connections 32 --duration 20s --latency "$URL" | tee "round-$round.txt"
done
grep -h "99%" round-*.txt
${FENCE}`,
  `${FENCE}json
{
  "route": "/products/[id]",
  "commit": "8f3a1c7",
  "connections": 32,
  "before": { "p50": 212, "p95": 640, "p99": 1180 },
  "after": { "p50": 41, "p95": 88, "p99": 131 },
  "notes": ["parallel fetches", "index on orders", "streamed recommendations"]
}
${FENCE}`,
];

const HEADINGS = [
  "Start with one request",
  "Do the work at the same time",
  "Let the slow parts arrive later",
  "Measure it the same way every time",
  "What changed for our customers",
];

const TABLE = `| Route | Before (p95) | After (p95) | Change |
| --- | ---: | ---: | ---: |
| \`/\` | 180 ms | 62 ms | -66% |
| \`/products/[id]\` | 640 ms | 88 ms | -86% |
| \`/category/[slug]\` | 910 ms | 143 ms | -84% |
| \`/checkout\` | 1,240 ms | 310 ms | -75% |`;

/** @type {Map<string, import("./types").Article>} */
const articles = new Map();

/** Any slug has an article. The same slug always has the same one. */
export function getArticle(/** @type {string} */ slug) {
  const known = articles.get(slug);
  if (known) return known;

  const d = dice(`article:${slug}`, 1);
  const paragraphs = d.sample(PARAGRAPHS, PARAGRAPHS.length);
  const words = slug.split("-").filter(Boolean);
  const topic = words.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  const title = `${topic}: how we made our store five times faster`;
  const excerpt =
    "We rebuilt the slowest pages of our store without a rewrite. This is what we measured, what we changed, and what we would do again.";
  const sections = HEADINGS.map((heading, index) => {
    const [first, second, third, fourth] = paragraphs.slice(index * 4, index * 4 + 4);
    const extra =
      index === 1
        ? `\n1. List every upstream call that the route makes.\n2. Mark the ones that need the result of another call.\n3. Start all the others *at the same time*.\n4. Measure again, with the [same script](https://example.com/load-script).\n`
        : index === 2
          ? `\n> A page that shows something useful in 100 ms and finishes in 400 ms feels faster than a page that shows everything in 300 ms.\n`
          : index === 4
            ? `\n${TABLE}\n\n- Fewer abandoned carts on mobile, **down 11%**\n- Fewer support tickets that say "slow", from 40 to 6 a week\n- One database instance fewer, which paid for the whole project\n`
            : "";
    return `## ${heading}\n\n${first}\n\n${second}\n${extra}\n${CODE_BLOCKS[index]}\n\n${third}\n\n${fourth}\n`;
  });
  const markdown = `# ${title}\n\n${excerpt}\n\n${sections.join("\n")}\n---\n\n*Questions? Write to [the platform team](mailto:platform@example.com) or read the [follow-up post](/blog/follow-up).*\n`;
  const article = {
    slug,
    title,
    excerpt,
    author: { name: `${d.pick(FIRST_NAMES)} ${d.pick(LAST_NAMES)}`, role: "Staff Engineer" },
    publishedAt: iso(EPOCH - d.int(1, 300) * DAY),
    readingMinutes: Math.ceil(markdown.split(/\s+/).length / 220),
    tags: d.sample(["performance", "react", "postgres", "caching", "streaming", "culture"], 3),
    markdown,
  };
  // Slugs come from URLs, so do not keep an unlimited number of them.
  if (articles.size < 100) articles.set(slug, article);
  return article;
}
