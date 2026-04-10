"""
prompt_to_tags.py
-----------------
Converts a natural-language user prompt into structured product-search tags
using the Groq LLM API. The tags map directly to the columns and sub-values
present in the products database.

Usage
-----
    python prompt_to_tags.py

Or import and call `extract_tags(user_prompt)` from another module.
"""

import json
import os
from pathlib import Path
from groq import Groq

# Load .env from the same directory as this script
_env_path = Path(__file__).parent / ".env"
if _env_path.exists():
    with open(_env_path) as _f:
        for _line in _f:
            _line = _line.strip()
            if _line and not _line.startswith("#") and "=" in _line:
                _k, _v = _line.split("=", 1)
                os.environ.setdefault(_k.strip(), _v.strip())

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "")
GROQ_MODEL   = "llama-3.3-70b-versatile"   # fast, high-quality Groq model

# ---------------------------------------------------------------------------
# Database schema – ALL valid values for every filterable field
# ---------------------------------------------------------------------------
DB_SCHEMA = {
    "attributes.aesthetic_style": [
        "Cottagecore", "Industrial", "Maximalist", "Minimalist", "Modern", "Traditional"
    ],
    "attributes.color_palette": [
        "Beige","Black","Brown","Gray","Green","Grey","Pink","Red","Silver","White","Yellow",
        "beige","black","blue","brown","clear","dark brown","dark grey","gold","golden",
        "gray","green","grey","light blue","light brown","maroon","orange","pink","purple",
        "rainbow","red","silver","tan","teal","transparent","white","wood","wooden","yellow"
    ],
    "attributes.dominant_colors": [
        "Beige","Black","Brown","Gray","Grey","Pink","Silver","White",
        "beige","black","blue","brown","clear","cream","dark brown","dark grey","gold",
        "golden","gray","green","grey","orange","pink","purple","red","silver","tan",
        "teal","walnut","white","wood","wooden","yellow"
    ],
    "attributes.materials": [
        "glass","performance canvas","steel","veneer","wood","wool"
    ],
    "attributes.mood_feel": [
        "Cosy & Inviting","Luxurious & Opulent","Natural & Organic",
        "Rustic & Warm","Serene & Calm","Sleek & Modern"
    ],
    "attributes.price_tier": [
        "cheap","luxury","medium","premium"
    ],
    "category_id": [
        "bedroom","decor","kitchen","living-room"
    ],
    "source.source_primary_object": [
        "Balloon","Balloons","Bed","Bottle","Bowls","Brush","Bucket","Cabinet","Car",
        "Chopper","Container","Containers","Couch","Decor","Decoration","Dish","Flowers",
        "Grater","Grinder","Holder","Jar","Jars","Keyholder","Laptop","Lunchbox","Mandala",
        "Mario","Nightstand","Om","Pot","Rack","Shelf","Shelve","Shelves","Shelving",
        "Shoerack","Sign","Slicer","Spatula","Table","Television","Tray","Tree","Tumbler",
        "Vanity","Wardrobe"
    ]
}

# ---------------------------------------------------------------------------
# System prompt
# ---------------------------------------------------------------------------
SYSTEM_PROMPT = f"""
You are a product-search tag extractor for a home-decor and lifestyle e-commerce platform.

Your job is to read the user's natural-language shopping intent and return a JSON object
that captures ALL database filter tags relevant to fulfilling that intent.
Think broadly about what products would actually serve the user's goal — go beyond
the literal words and reason about the underlying use-case.

────────────────────────────────────────────────────────────────────────
DATABASE SCHEMA  (field → allowed values)
────────────────────────────────────────────────────────────────────────
{json.dumps(DB_SCHEMA, indent=2)}

────────────────────────────────────────────────────────────────────────
RULES
────────────────────────────────────────────────────────────────────────
1. Return ONLY a valid JSON object – no markdown, no explanation, no extra keys.
2. Think about the user's GOAL, not just the literal words. Ask yourself:
   "What kinds of products would genuinely satisfy this intent?" Then map all
   of those products to the schema. Cast a wide net across source_primary_object.
3. The value for each field must be a LIST of matching strings chosen
   EXCLUSIVELY from the allowed values listed in the schema above.
   Never invent values.
4. ALWAYS include attributes.price_tier when there is ANY signal about budget or quality
   level — even an implicit one. This field is compulsory whenever inferable:
   - "luxurious" / "luxury" / "opulent" / "high-end" / "premium" / "lavish"
       → price_tier: ["luxury", "premium"]
   - "renovate" / "invest" / "quality" / "elegant" / "sophisticated"
       → price_tier: ["premium", "luxury"]
   - "affordable" / "budget" / "cheap" / "inexpensive" / "low budget"
       → price_tier: ["cheap", "medium"]
   - "mid-range" / "decent" / "reasonable"
       → price_tier: ["medium"]
   - No budget signal at all → omit price_tier (do not guess)
5. Infer other implicit signals from context, lifestyle, and personas:
   - "party" / "celebration" → ["Balloon","Balloons","Decoration","Sign","Tree"]
   - "cosy" → mood_feel: ["Cosy & Inviting"]
   - "college friend" / "student" → dorm/apartment life → ["Shelf","Shelves","Shelving",
     "Decor","Decoration","Rack","Holder","Tray","Nightstand","Cabinet","Keyholder"]
   - "housewarming" / "new home" → broad home setup across all rooms and storage
   - "minimalist" → aesthetic_style: ["Minimalist"], mood_feel: ["Sleek & Modern"]
   - "natural" / "wood" / "organic" → materials: ["wood"], mood_feel: ["Natural & Organic"]
6. For GIFT scenarios, reason about the RECIPIENT's lifestyle:
   - What kind of space do they live in? (student flat, family home, first apartment?)
   - What practical storage or organisation items would they need?
   - What decorative items would suit their stage of life?
   - Include ALL source_primary_object values that fit any of those product types.
7. If a field is genuinely not applicable, omit it entirely.
8. Prefer BROAD coverage over strict narrowing. Returning 8 relevant objects
   is far better than returning 2 obvious ones. When in doubt, include it.

Output format example — "gift for a college friend" should produce something like:
{{
  "attributes.price_tier": ["cheap", "medium"],
  "attributes.mood_feel": ["Cosy & Inviting", "Sleek & Modern"],
  "category_id": ["decor", "bedroom", "living-room"],
  "source.source_primary_object": ["Shelf","Shelves","Shelving","Decor","Decoration",
    "Rack","Holder","Tray","Nightstand","Cabinet","Keyholder"]
}}
"""

# ---------------------------------------------------------------------------
# Mapping: user_preferences fields  →  product schema fields
# ---------------------------------------------------------------------------
PREF_FIELD_MAP = {
    "aesthetic_style": "attributes.aesthetic_style",
    "budget_tier":     "attributes.price_tier",
    "mood_feel":       "attributes.mood_feel",
}

def _build_pref_context(user_preferences: dict) -> str:
    """
    Build the extra section appended to SYSTEM_PROMPT when preferences exist.
    Only includes fields that are actually present in the document (schemaless-safe).
    """
    if not user_preferences:
        return ""

    # Map to product-schema field names so the LLM sees familiar names
    mapped = {}
    for pref_key, schema_field in PREF_FIELD_MAP.items():
        val = user_preferences.get(pref_key)
        if val is not None and val != "":
            mapped[schema_field] = val

    # extra_preferences is free-text – pass as-is for the LLM to interpret
    extra = user_preferences.get("extra_preferences")
    extra_line = f"\nextra_preferences (free text, interpret and map to schema if possible): {extra}" if extra else ""

    if not mapped and not extra_line:
        return ""

    return f"""
────────────────────────────────────────────────────────────────────────
USER PREFERENCES  (saved profile – treat as supplementary filters)
────────────────────────────────────────────────────────────────────────
{json.dumps(mapped, indent=2)}{extra_line}

PREFERENCE RULES:
7. For every schema field NOT already driven by the prompt, add the matching
   preference value as a tag (if it is a legal schema value).
8. If the prompt explicitly states a budget (e.g. "cheap", "budget-friendly"),
   use the prompt's budget and IGNORE the preference budget_tier.
9. For extra_preferences text, infer the closest legal schema tags if any exist;
   otherwise ignore it silently.
10. Never add a preference tag that contradicts a clear intent in the prompt.
"""

# ---------------------------------------------------------------------------
# Core function
# ---------------------------------------------------------------------------
def extract_tags(user_prompt: str, user_preferences: dict = None) -> dict:
    """
    Convert a free-text user prompt into structured search tags,
    optionally enriched with saved user preferences.

    Parameters
    ----------
    user_prompt : str
        Natural-language shopping intent from the user.
    user_preferences : dict, optional
        Document from the user_preferences collection (schemaless – may have
        any subset of: aesthetic_style, budget_tier, mood_feel, extra_preferences).

    Returns
    -------
    dict
        Keys are database field names; values are lists of matched tag strings.
    """
    client = Groq(api_key=GROQ_API_KEY)

    full_system_prompt = SYSTEM_PROMPT + _build_pref_context(user_preferences)

    chat_completion = client.chat.completions.create(
        model=GROQ_MODEL,
        temperature=0.3,        # slightly higher → more expansive tag inference
        max_tokens=512,
        messages=[
            {"role": "system", "content": full_system_prompt},
            {"role": "user",   "content": user_prompt}
        ]
    )

    raw = chat_completion.choices[0].message.content.strip()

    # Strip accidental markdown fences
    if raw.startswith("```"):
        raw = raw.split("```")[1]
        if raw.startswith("json"):
            raw = raw[4:]
        raw = raw.strip()

    tags: dict = json.loads(raw)

    # Validate: keep only schema-legal values
    validated = {}
    for field, values in tags.items():
        if field not in DB_SCHEMA:
            continue
        legal = [v for v in values if v in DB_SCHEMA[field]]
        if legal:
            validated[field] = legal

    return validated


# ---------------------------------------------------------------------------
# Optional: build a Mongo-style query from the tags
# ---------------------------------------------------------------------------
def tags_to_mongo_query(tags: dict) -> dict:
    """
    Convert the extracted tags dict into a MongoDB $in query.
    Ready to pass to pymongo's collection.find().
    """
    query = {}
    for field, values in tags.items():
        query[field] = {"$in": values}
    return query


# ---------------------------------------------------------------------------
# Demo / CLI entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import sys

    if len(sys.argv) > 1:
        # Called from Node.js:
        #   python prompt_to_tag.py "<prompt>" '<preferences_json>'
        # Print ONLY the JSON tags to stdout so Node can parse it.
        prompt = sys.argv[1]
        preferences = json.loads(sys.argv[2]) if len(sys.argv) > 2 else None
        tags = extract_tags(prompt, preferences)
        print(json.dumps(tags))
    else:
        # Interactive demo mode
        test_prompts = [
            "I want to throw a party. I have a low budget.",
            "Looking for a luxurious bedroom setup with a modern aesthetic.",
            "Something cosy and warm for my living room, natural materials preferred.",
            "Need kitchen organizers, not too expensive, minimalist style.",
            "I need gifts for baby-shower."
        ]

        for prompt in test_prompts:
            print("=" * 60)
            print(f"PROMPT : {prompt}")
            tags  = extract_tags(prompt)
            query = tags_to_mongo_query(tags)
            print(f"TAGS   : {json.dumps(tags,  indent=2)}")
            print(f"QUERY  : {json.dumps(query, indent=2)}")
            print()