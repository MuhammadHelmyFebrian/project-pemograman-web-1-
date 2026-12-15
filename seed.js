require("dotenv").config();

const fs = require("fs");
const path = require("path");
const vm = require("vm");

async function main() {
  if (!process.env.SEED_KEY) {
    throw new Error("Set SEED_KEY in .env before seeding the catalog.");
  }

  const html = fs.readFileSync(path.join(__dirname, "1.html"), "utf8");
  const match = html.match(/const WORLD_RECIPES_DB = (\[[\s\S]*?^    \]);/m);
  if (!match) throw new Error("Could not find WORLD_RECIPES_DB in 1.html.");
  const recipes = vm.runInNewContext(`(${match[1]})`, Object.create(null), { timeout: 1000 });
  const response = await fetch(`http://localhost:${process.env.PORT || 3000}/api/admin/seed`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-seed-key": process.env.SEED_KEY
    },
    body: JSON.stringify({ recipes })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Seed failed with HTTP ${response.status}.`);
  console.log(`Catalog seeded: ${result.inserted} new recipes added.`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
