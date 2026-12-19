import 'dotenv/config';
import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import Product from './models/Product.js';

const seedPath = path.resolve('data/products.json');
const rawItems = JSON.parse(fs.readFileSync(seedPath, 'utf8'));

async function run() {
  const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error('MONGO_URI is missing in .env');
  }
  await mongoose.connect(mongoUri, { dbName: process.env.DB_NAME || 'GreenBasket' });

  for (const item of rawItems) {
    const doc = {
      name: item.name,
      category: item.category,
      storeName: item.storeName,
      unit: item.unit,
      price: item.price,
      discountPrice: item.discountPrice ?? item.price,
      stock: item.stock ?? 0,
      image: item.image,
      description: item.description ?? '',
      isFeatured: Boolean(item.isFeatured),
      approvalStatus: item.approvalStatus || 'approved',
      seedId: item.id,
    };

    const { image, ...insertDoc } = doc;
    await Product.updateOne(
      { seedId: item.id },
      { $setOnInsert: insertDoc, $set: { image } },
      { upsert: true }
    );
  }

  console.log(`Seeded/verified ${rawItems.length} products in MongoDB.`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
