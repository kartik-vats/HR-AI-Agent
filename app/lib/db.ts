import mongoose from "mongoose";
import dns from "node:dns";


dns.setServers(["8.8.8.8", "1.1.1.1"]);
declare global {
  var _mongooseConnectionPromise:
    Promise<typeof mongoose> | null | undefined;
}

export default async function connectDB() {


  console.log("DNS Servers:", dns.getServers());

  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI environment variable is missing");
  }

  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }

  if (!global._mongooseConnectionPromise) {
    global._mongooseConnectionPromise = mongoose
      .connect(uri)
      .catch((error) => {
        global._mongooseConnectionPromise = null;
        throw error;
      });
  }

  return global._mongooseConnectionPromise;
}