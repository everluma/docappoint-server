// ১. সবার আগে DNS সেট করুন (কানেকশন এরর দূর করার জন্য)
const dns = require('node:dns');
dns.setServers(['8.8.8.8', '8.8.4.4']); 

require("dotenv").config();
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");

const client = require("./utils/db");

const app = express();
const port = process.env.PORT || 5000;

// CORS কনফিগারেশন (ক্রিডেনশিয়াল সহ)
app.use(
  cors({
    origin: ["http://localhost:3000", "https://vercel.app"], // আপনার লাইভ সাইটের লিংক এখানে দিবেন পরে
    credentials: true,
  })
);

app.use(express.json());
app.use(cookieParser());

// 🛡️ মিডলওয়্যার: JWT ভেরিফাই করার জন্য (Private Routes এর জন্য)
const verifyToken = (req, res, next) => {
  const token = req.cookies?.token;
  
  if (!token) {
    return res.status(401).send({ message: "Unauthorized access" });
  }

  jwt.verify(token, process.env.ACCESS_TOKEN_SECRET, (err, decoded) => {
    if (err) {
      return res.status(403).send({ message: "Forbidden access" });
    }
    req.user = decoded;
    next();
  });
};

async function run() {
  try {
    // MongoDB কানেক্ট
    await client.connect();
    await client.db("admin").command({ ping: 1 });
    console.log("MongoDB Connected Successfully!");

    // 🗃️ COLLECTIONS
    const doctorsCollection = client.db("docappointDB").collection("doctors");
    const bookingsCollection = client.db("docappointDB").collection("bookings");

    // 🔑 AUTHENTICATION: JWT টোকেন তৈরি ও কুকিতে সেট করা (Login এর সময়)
    app.post("/jwt", async (req, res) => {
      const user = req.body;
      const token = jwt.sign(user, process.env.ACCESS_TOKEN_SECRET, {
        expiresIn: "7d",
      });

      res
        .cookie("token", token, {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: process.env.NODE_ENV === "production" ? "none" : "strict",
        })
        .send({ success: true });
    });

    // 🚪 AUTHENTICATION: লগআউটের সময় টোকেন রিমুভ করা
    app.post("/logout", async (req, res) => {
      res
        .clearCookie("token", {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: process.env.NODE_ENV === "production" ? "none" : "strict",
        })
        .send({ success: true });
    });


    // 🩺 DOCTORS: সব ডাক্তারদের ডাটা গেট করা (With Search & Sorting Challenge)
    // URL Example: /doctors?search=Ayesha&sort=fee_asc
    app.get("/doctors", async (req, res) => {
      const search = req.query.search || "";
      const sort = req.query.sort; // 'fee_asc' বা 'fee_desc'

      // সার্চ কুয়েরি (ডাক্তারের নাম দিয়ে সার্চ)
      let query = {
        name: { $regex: search, $options: "i" }
      };

      // সর্টিং অপশন
      let sortOptions = {};
      if (sort === "fee_asc") {
        sortOptions = { fee: 1 };
      } else if (sort === "fee_desc") {
        sortOptions = { fee: -1 };
      }

      const result = await doctorsCollection.find(query).sort(sortOptions).toArray();
      res.send(result);
    });

    // ⭐ TOP DOCTORS: হোম পেজের জন্য ৩ জন হাই-রেটেড ডাক্তার
    app.get("/top-doctors", async (req, res) => {
      // এখানে .limit(3) ব্যবহার করা হয়েছে রিকোয়ারমেন্ট অনুযায়ী
      const result = await doctorsCollection.find().limit(3).toArray();
      res.send(result);
    });

    // 🔍 DOCTOR DETAILS: নির্দিষ্ট একজন ডাক্তারের ডিটেইলস দেখা
    app.get("/doctors/:id", async (req, res) => {
      const id = req.params.id;
      // যদি আপনার MongoDB আইডি string হয় তবে সরাসরি { id: id } অথবা ObjectId ব্যবহার করতে পারেন
      // ডেমো ডাটাতে যেহেতু "id": "d1" আছে, তাই সরাসরি id দিয়ে খোঁজা হচ্ছে:
      const query = { id: id }; 
      const result = await doctorsCollection.findOne(query);
      res.send(result);
    });


    // 📅 BOOKINGS: নতুন অ্যাপয়েন্টমেন্ট বুক করা (Create)
    app.post("/bookings", async (req, res) => {
      const booking = req.body;
      const result = await bookingsCollection.insertOne(booking);
      res.send(result);
    });

    // 📋 BOOKINGS: নির্দিষ্ট লগইন থাকা ইউজারের সব বুকিং দেখা (Private Route + JWT Verified)
    app.get("/bookings", verifyToken, async (req, res) => {
      const email = req.query.email;
      
      // টোকেনের ইমেইল আর রিকোয়েস্টের ইমেইল মিলছে কিনা নিরাপত্তা যাচাই
      if (req.user.email !== email) {
        return res.status(403).send({ message: "Forbidden access" });
      }

      const query = { userEmail: email };
      const result = await bookingsCollection.find(query).toArray();
      res.send(result);
    });

    // 🔄 BOOKINGS: বুকিং আপডেট করা (Update - Private Route)
    app.put("/bookings/:id", verifyToken, async (req, res) => {
      const { ObjectId } = require("mongodb");
      const id = req.params.id;
      const updatedBooking = req.body;
      
      const filter = { _id: new ObjectId(id) };
      const options = { upsert: true };
      
      // রিকোয়ারমেন্ট অনুযায়ী ডাক্তার রিলেটেড ইনফো এবং নিজের ইমেইল আপডেট করা যাবে না (Read-only)
      // শুধুমাত্র পেশেন্টের ফোন, নাম, ডেট ও টাইম আপডেট হবে
      const updateDoc = {
        $set: {
          patientName: updatedBooking.patientName,
          gender: updatedBooking.gender,
          phone: updatedBooking.phone,
          appointmentDate: updatedBooking.appointmentDate,
          appointmentTime: updatedBooking.appointmentTime,
        },
      };

      const result = await bookingsCollection.updateOne(filter, updateDoc, options);
      res.send(result);
    });

    // ❌ BOOKINGS: বুকিং ডিলিট করা (Delete - Private Route)
    app.delete("/bookings/:id", verifyToken, async (req, res) => {
      const { ObjectId } = require("mongodb");
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };
      
      const result = await bookingsCollection.deleteOne(query);
      res.send(result);
    });

  } catch (error) {
    console.error(error);
  }
}

run().catch(console.dir);

// টেস্ট রুট
app.get("/", (req, res) => {
  res.send("DocAppoint Server is Running Perfectly!");
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
