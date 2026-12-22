/** The texts of the landing page. */

export type Feature = {
  title: string;
  body: string;
  /** An SVG path for a 24 x 24 icon, drawn as an outline. */
  icon: string;
};

export const FEATURES: Feature[] = [
  {
    title: "Tested by people who use it",
    body: "Our buyers ride, run and cook with every product for at least twelve weeks before it gets a page in this store.",
    icon: "M4 12l5 5L20 6",
  },
  {
    title: "Repairs at the cost of the parts",
    body: "Send it back when it breaks. Two workshops fix soles, zips, straps and wheels, and most repairs leave within five days.",
    icon: "M14 6a4 4 0 0 0 5 5L10 20a2.8 2.8 0 0 1-4-4l9-9z",
  },
  {
    title: "Free returns for 60 days",
    body: "Wear it, ride it, cook with it. If it is not right for you, the label in the box brings it back to us for free.",
    icon: "M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10",
  },
  {
    title: "Ships today before 4 pm",
    body: "Orders leave our own warehouse on the day they arrive, and most of them reach you in two to four business days.",
    icon: "M2 6h12v11H2zM14 10h4l4 4v3h-8M6 20a2 2 0 1 0 0-4M18 20a2 2 0 1 0 0-4",
  },
  {
    title: "Honest stock numbers",
    body: "The number on the product page comes from the shelf. We never invent a last item to hurry you.",
    icon: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  },
  {
    title: "Reviews from real orders",
    body: "Only customers who kept the product can rate it, and we publish the two-star reviews next to the five-star ones.",
    icon: "M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 16.9 6.4 20l1.3-6.2L3 9.5l6.3-.7z",
  },
  {
    title: "Fit advice from a person",
    body: "Tell us what you wear now and where you are going. The people who answer have tried on every size that we stock.",
    icon: "M4 5h16v11H9l-5 4z",
  },
  {
    title: "Fair prices, all year",
    body: "Products go on sale when a season ends, not every second weekend. The price that you see is the price that you pay.",
    icon: "M3 12V4h8l10 10-8 8zM8 8v.01",
  },
  {
    title: "Packaging you can recycle",
    body: "Boxes are paper, tape is paper, and the padding is last week's boxes. There is no plastic to sort out.",
    icon: "M12 3l9 5v8l-9 5-9-5V8zM3 8l9 5 9-5M12 13v8",
  },
  {
    title: "Bikes arrive ready to ride",
    body: "A mechanic builds and tunes each bike before it ships. You turn the handlebar, fit the pedals and go.",
    icon: "M6 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8M18 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8M6 15l4-8h5l3 8M10 7l4 8H6",
  },
  {
    title: "Second-hand, first-rate",
    body: "Returned and traded-in gear is cleaned, repaired and sold again with a warranty of one year.",
    icon: "M4 11a8 8 0 0 1 14-4l2 2M20 4v5h-5M20 13a8 8 0 0 1-14 4l-2-2M4 20v-5h5",
  },
  {
    title: "Pay the way you like",
    body: "Cards, wallets, bank transfer, or three payments without interest for orders over $150.",
    icon: "M2 6h20v12H2zM2 10h20M6 15h4",
  },
];

export type Plan = {
  name: string;
  priceDollars: number;
  summary: string;
  benefits: string[];
  isFeatured: boolean;
};

export const PLANS: Plan[] = [
  {
    name: "Free",
    priceDollars: 0,
    summary: "For everybody with an account.",
    benefits: [
      "Free shipping over $75",
      "Free returns for 60 days",
      "One point for every dollar",
      "Order history and invoices",
    ],
    isFeatured: false,
  },
  {
    name: "Plus",
    priceDollars: 49,
    summary: "For people who order every season.",
    benefits: [
      "Free shipping on every order",
      "Free returns for 120 days",
      "Two points for every dollar",
      "One free repair a year",
      "Sales open a day earlier",
    ],
    isFeatured: true,
  },
  {
    name: "Pro",
    priceDollars: 129,
    summary: "For guides, couriers and kitchens.",
    benefits: [
      "Everything in Plus",
      "10% off all full prices",
      "Repairs without a limit",
      "Loan gear while we repair yours",
      "A named contact by phone",
    ],
    isFeatured: false,
  },
];

export const QUESTIONS: { question: string; answer: string }[] = [
  {
    question: "How long does delivery take?",
    answer:
      "Two to four business days in the contiguous United States, and five to eight to Alaska and Hawaii. Bikes take two days more, because a mechanic builds them after you order.",
  },
  {
    question: "What if it does not fit?",
    answer:
      "Send it back within 60 days, even if you have worn it outside. Print the label from your account, or bring the parcel to any drop-off point. The refund arrives within three days after the parcel does.",
  },
  {
    question: "How do repairs work?",
    answer:
      "Open the order in your account and choose the item. We answer with an estimate for the parts within a day, and you only pay after you agree to it. Labor is always free for things that you bought here.",
  },
  {
    question: "Can I change or cancel an order?",
    answer:
      "Until it leaves the warehouse, yes. Most orders leave on the same day, so call us if it is urgent. After that, refuse the parcel at the door and we refund the order in full.",
  },
  {
    question: "Do you ship abroad?",
    answer:
      "To Canada and Mexico, with duties included in the price at checkout. We are working on Europe, but we do not want to promise a date yet.",
  },
  {
    question: "What happens to my points?",
    answer:
      "A hundred points are worth one dollar at checkout. They stay in your account for two years after your last order, and we send you a reminder before they expire.",
  },
];
