import express from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import cookieParser from "cookie-parser";
import cors from "cors";
import path from "path";
import { fileURLToPath } from 'url';
import { connectDB, User, Product, Category, Order, Stats, MenuItem, InventoryItem } from "./config/database.js";
import categoryRoutes from "./routes/categoryroute.js";
import productRoutes from "./routes/productroute.js";

dotenv.config();
if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET not defined in .env");
}

const app = express();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

await connectDB();

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(process.cwd(), "public")));
app.use('/images', express.static(path.join(process.cwd(), "images")));
app.set("view engine", "ejs");
app.set('views', './views');

app.use("/api/categories", categoryRoutes);
app.use("/api/products", productRoutes);

// ✅ FIXED: Serve static files properly
app.use(express.static(path.join(__dirname, 'public')));

// Handle favicon requests gracefully
app.get('/favicon.ico', (req, res) => {
  res.status(204).end();
});

const pages = ["login", "register", "order"];
pages.forEach(page => {
  app.get(`/${page.toLowerCase()}`, (req, res) => res.render(page));
});

const verifyToken = (req, res, next) => {
  try {
    const token = req.cookies.token;
    if (!token) return res.redirect("/login");

    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (err) {
    console.error("Token verification failed:", err);
    res.clearCookie("token");
    res.redirect("/login");
  }
};

app.get('/', (req, res) => {
  res.redirect('/login');
});

// ✅ FIXED: Allow registration from multiple sources
app.post("/register", async (req, res) => {
  try {
    const { user, pass, role } = req.body;
    
    if (!user || !pass) {
      return res.status(400).json({  
        message: "Username and password are required" 
      });
    }

    const existingUser = await User.findOne({ username: user });
    if (existingUser) {
      return res.status(409).json({ 
        message: "User already exists" 
      });
    }

    const hashedPassword = bcrypt.hashSync(pass, 10);
    const newUser = new User({ 
      username: user, 
      password: hashedPassword, 
      role: role || "staff",
      status: "active"
    });

    await newUser.save(); 
    
    res.status(201).json({  
      message: "Staff account created successfully" 
    });
  } catch (err) {
    console.error("Register error:", err);
    res.status(500).json({ 
      message: "Server error" 
    });
  }
});

app.post("/login", async (req, res) => {
  try {
    const { user, pass } = req.body;

    const existingUser = await User.findOne({ username: user });
    if (!existingUser) {
      return res.render("login", {
        error: "User not found"
      });
    }

    if (existingUser.status === "inactive") {
      return res.render("login", {
        error: "Account is deactivated"
      });
    }

    const isMatch = bcrypt.compareSync(pass, existingUser.password);
    if (!isMatch) {
      return res.render("login", {
        error: "Invalid password"
      });
    }

    const token = jwt.sign(
      { 
        id: existingUser._id, 
        username: existingUser.username, 
        role: existingUser.role 
      },
      process.env.JWT_SECRET,
      { expiresIn: "365d" }
    );

    res.cookie("token", token, {
      httpOnly: true,
      sameSite: "strict",
      maxAge: 1000 * 60 * 60 * 24 * 365,
      secure: process.env.NODE_ENV === 'production'
    });

    if (existingUser.role === "admin") {
      return res.redirect("/admindashboard");
    } else {
      return res.redirect("/staffdashboard");
    }

  } catch (err) {
    console.error("LOGIN ERROR:", err);
    res.render("login", {
      error: "Login error"
    });
  }
});

// ==================== INVENTORY ROUTES ====================

app.get("/api/inventory", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { category, status, search } = req.query;
    let query = {};

    if (category && category !== 'all') {
      query.category = category;
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    if (search) {
      query.name = { $regex: search, $options: 'i' };
    }

    const items = await InventoryItem.find(query).sort({ currentStock: 1 });
    res.json({ success: true, data: items });
  } catch (error) {
    console.error('Get inventory items error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.get("/api/inventory/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const item = await InventoryItem.findById(req.params.id);
    
    if (!item) {
      return res.status(404).json({ 
        success: false, 
        message: 'Inventory item not found' 
      });
    }

    res.json({ success: true, data: item });
  } catch (error) {
    console.error('Get inventory item error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.post("/api/inventory", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { name, category, currentStock, minStock, price } = req.body;

    if (!name || !category || !price) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide name, category, and price' 
      });
    }

    if (currentStock < 0 || minStock < 0 || price < 0) {
      return res.status(400).json({ 
        success: false, 
        message: 'Stock and price values cannot be negative' 
      });
    }

    const existingItem = await InventoryItem.findOne({ 
      name: { $regex: new RegExp(`^${name}$`, 'i') } 
    });

    if (existingItem) {
      return res.status(400).json({ 
        success: false, 
        message: 'Inventory item with this name already exists' 
      });
    }

    const newItem = new InventoryItem({
      name,
      category,
      currentStock: currentStock || 0,
      minStock: minStock || 10,
      price: parseFloat(price),
      lastRestock: new Date(),
      status: 'sufficient'
    });

    await newItem.save();

    try {
      await Stats.updateInventoryStats();
    } catch (statsError) {
      console.error('Stats update error:', statsError);
    }

    res.status(201).json({ 
      success: true, 
      message: 'Inventory item added successfully',
      data: newItem
    });
  } catch (error) {
    console.error('Add inventory item error:', error);
    
    if (error.name === 'ValidationError') {
      return res.status(400).json({ 
        success: false, 
        message: error.message 
      });
    }
    
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.put("/api/inventory/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { name, category, currentStock, minStock, price } = req.body;

    const updatedItem = await InventoryItem.findByIdAndUpdate(
      req.params.id,
      { 
        name, 
        category,
        currentStock: parseFloat(currentStock),
        minStock: parseFloat(minStock),
        price: parseFloat(price),
        updatedAt: Date.now()
      },
      { new: true, runValidators: true }
    );

    if (!updatedItem) {
      return res.status(404).json({ 
        success: false, 
        message: 'Inventory item not found' 
      });
    }

    try {
      await Stats.updateInventoryStats();
    } catch (statsError) {
      console.error('Stats update error:', statsError);
    }

    res.json({ 
      success: true, 
      message: 'Inventory item updated successfully',
      data: updatedItem
    });
  } catch (error) {
    console.error('Update inventory item error:', error);
    
    if (error.name === 'ValidationError') {
      return res.status(400).json({ 
        success: false, 
        message: error.message 
      });
    }
    
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.post("/api/inventory/:id/restock", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { quantity, cost, notes } = req.body;

    if (!quantity || quantity <= 0) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide a valid quantity' 
      });
    }

    if (!cost || cost < 0) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide a valid cost' 
      });
    }

    const item = await InventoryItem.findById(req.params.id);
    
    if (!item) {
      return res.status(404).json({ 
        success: false, 
        message: 'Inventory item not found' 
      });
    }

    item.currentStock += parseInt(quantity);
    item.lastRestock = new Date();
    
    item.restockHistory.push({
      quantity: parseInt(quantity),
      cost: parseFloat(cost),
      notes: notes || '',
      date: new Date(),
      userId: req.user.id
    });

    await item.save();

    try {
      await Stats.updateStats(
        { items: [] },
        { type: 'restock', cost: parseFloat(cost) }
      );
    } catch (statsError) {
      console.error('Stats update error:', statsError);
    }

    res.json({ 
      success: true, 
      message: 'Inventory restocked successfully',
      data: item
    });
  } catch (error) {
    console.error('Restock inventory item error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.delete("/api/inventory/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const deletedItem = await InventoryItem.findByIdAndDelete(req.params.id);

    if (!deletedItem) {
      return res.status(404).json({ 
        success: false, 
        message: 'Inventory item not found' 
      });
    }

    try {
      await Stats.updateInventoryStats();
    } catch (statsError) {
      console.error('Stats update error:', statsError);
    }

    res.json({ 
      success: true, 
      message: 'Inventory item deleted successfully' 
    });
  } catch (error) {
    console.error('Delete inventory item error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.get("/api/inventory/categories/all", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const categories = [
      'Rice Bowl Meals',
      'Hot Sizzlers',
      'Party Tray',
      'Drinks',
      'Coffee',
      'Milk Tea',
      'Frappe',
      'Snacks & Appetizer',
      'Budget Meals Served with Rice',
      'Specialties'
    ];
    
    res.json({ success: true, data: categories });
  } catch (error) {
    console.error('Get inventory categories error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// ==================== SALES & REPORTS ROUTES ====================

app.get("/api/sales/weekly", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const oneWeekAgo = new Date();
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

    const orders = await Order.find({
      createdAt: { $gte: oneWeekAgo },
      status: 'completed'
    }).sort({ createdAt: 1 });

    const weeklyData = {};
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    for (let i = 0; i < 7; i++) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const dayName = days[date.getDay()];
      weeklyData[dayName] = {
        total: 0,
        date: date.toLocaleDateString(),
        items: {}
      };
    }

    orders.forEach(order => {
      const dayName = days[order.createdAt.getDay()];
      if (weeklyData[dayName]) {
        weeklyData[dayName].total += order.total;
        
        order.items.forEach(item => {
          if (!weeklyData[dayName].items[item.name]) {
            weeklyData[dayName].items[item.name] = {
              quantity: 0,
              price: item.price
            };
          }
          weeklyData[dayName].items[item.name].quantity += item.quantity;
        });
      }
    });

    res.json({ success: true, data: weeklyData });
  } catch (error) {
    console.error('Get weekly sales error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.get("/api/inventory/summary", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const items = await InventoryItem.find();
    
    let totalItems = items.length;
    let lowStock = 0;
    let outOfStock = 0;
    let totalValue = 0;

    items.forEach(item => {
      if (item.status === "low" || item.status === "critical") {
        lowStock++;
      }
      if (item.status === "out") {
        outOfStock++;
      }
      if (item.price && item.currentStock) {
        totalValue += item.currentStock * item.price;
      }
    });

    res.json({
      success: true,
      data: {
        totalItems,
        lowStock,
        outOfStock,
        totalValue: parseFloat(totalValue.toFixed(2))
      }
    });
  } catch (error) {
    console.error('Get inventory summary error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// ==================== PRODUCTS API ====================

// ✅ FIXED: Simplified products API
app.get('/api/products', async (req, res) => {
  try {
    // Get products from MenuItem collection (not Product)
    const products = await MenuItem.find({ status: 'available' }).lean();
    
    // Also get products from Product collection for backward compatibility
    const oldProducts = await Product.find().populate('category', 'name').lean();
    
    // Combine both sources, prioritize MenuItem
    const allProducts = products.map(product => ({
      id: product._id.toString(),
      name: product.name,
      price: product.price,
      category: product.category,
      stock: 100, // Default stock for menu items
      image: product.image || 'default_food.png',
      vatable: true,
      unit: 'pcs'
    }));
    
    // Add old products if they don't already exist
    oldProducts.forEach(product => {
      const exists = allProducts.find(p => p.name === product.name);
      if (!exists) {
        allProducts.push({
          id: product._id.toString(),
          name: product.name,
          price: product.price,
          category: product.category ? product.category.name : 'Uncategorized',
          stock: product.stock || 100,
          image: product.image || 'default_food.png',
          vatable: true,
          unit: 'pcs'
        });
      }
    });
    
    console.log(`✅ Serving ${allProducts.length} products to frontend`);
    res.json(allProducts);
  } catch (error) {
    console.error('Products fetch error:', error);
    res.status(500).json([]); // Return empty array instead of error for frontend fallback
  }
});

app.post('/api/products/:id/image', async (req, res) => {
  try {
    const { id } = req.params;
    const { image } = req.body;
    
    const product = await Product.findByIdAndUpdate(
      id,
      { image },
      { new: true }
    );
    
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }
    
    res.json({ success: true, product });
  } catch (error) {
    console.error('Product image update error:', error);
    res.status(500).json({ 
      error: error.message 
    });
  }
});

// ✅ FIXED: Orders API
app.post('/api/orders', async (req, res) => {
  try {
    const orderData = req.body;
    
    console.log('📦 Order received:', JSON.stringify(orderData, null, 2));
    
    if (!orderData.items || !orderData.items.length) {
      return res.status(400).json({ 
        success: false, 
        message: "No items in order" 
      });
    }
    
    if (!orderData.total || orderData.total <= 0) {
      return res.status(400).json({ 
        success: false, 
        message: "Total amount is required and must be greater than 0" 
      });
    }
    
    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
    
    // Get order count for today
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date();
    endOfDay.setHours(23, 59, 59, 999);
    
    const orderCount = await Order.countDocuments({
      createdAt: { $gte: startOfDay, $lt: endOfDay }
    });
    
    const orderNumber = `ORD-${dateStr}-${(orderCount + 1).toString().padStart(3, '0')}`;
    
    // Create order items
    const orderItems = orderData.items.map(item => ({
      name: item.name || "Unknown Item",
      price: item.price || 0,
      quantity: item.quantity || 1,
      productId: item._id || null
    }));
    
    const order = new Order({
      orderNumber,
      items: orderItems,
      subtotal: orderData.subtotal || 0,
      tax: orderData.tax || 0,
      total: orderData.total || 0,
      payment: {
        method: orderData.payment?.method || "cash",
        amountPaid: orderData.payment?.amountPaid || orderData.total,
        change: orderData.payment?.change || 0,
        status: "completed"
      },
      type: orderData.type || "Dine In",
      status: "completed",
      notes: orderData.notes || "",
      tableNumber: orderData.tableNumber || null
    });
    
    const savedOrder = await order.save();
    console.log(`✅ Order saved: ${savedOrder.orderNumber} (${savedOrder._id})`);
    
    // Update inventory stock
    for (const item of orderData.items) {
      if (item._id) {
        // Try to find in MenuItem first
        const menuItem = await MenuItem.findById(item._id);
        if (menuItem) {
          // Update stock if it exists
          if (menuItem.stock !== undefined) {
            menuItem.stock -= item.quantity;
            if (menuItem.stock < 0) menuItem.stock = 0;
            await menuItem.save();
          }
        } else {
          // Try Product collection for backward compatibility
          const product = await Product.findById(item._id);
          if (product && product.stock !== undefined) {
            product.stock -= item.quantity;
            if (product.stock < 0) product.stock = 0;
            await product.save();
          }
        }
      }
    }
    
    // Update stats
    try {
      if (Stats && typeof Stats.updateStats === 'function') {
        await Stats.updateStats({
          total: orderData.total,
          subtotal: orderData.subtotal,
          tax: orderData.tax,
          payment: orderData.payment
        });
      }
    } catch (statsError) {
      console.error('Stats update error:', statsError);
    }
    
    res.json({ 
      success: true, 
      orderId: savedOrder._id,
      orderNumber: savedOrder.orderNumber,
      message: "Order processed successfully"
    });
    
  } catch (error) {
    console.error('❌ Order creation error:', error);
    res.status(500).json({ 
      success: false, 
      message: "Failed to save order: " + error.message
    });
  }
});

// ==================== STATS API ====================

app.get('/api/stats', verifyToken, async (req, res) => {
  try {
    const totalOrders = await Order.countDocuments();
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const ordersToday = await Order.countDocuments({
      createdAt: { $gte: today }
    });
    
    const totalRevenueResult = await Order.aggregate([
      { $group: { _id: null, total: { $sum: "$total" } } }
    ]);
    
    const totalRevenue = totalRevenueResult[0]?.total || 0;
    
    const paymentStats = await Order.aggregate([
      { $group: { _id: "$payment.method", count: { $sum: 1 } } }
    ]);
    
    const paymentStatsObj = {
      cash: 0,
      gcash: 0
    };
    
    paymentStats.forEach(stat => {
      if (stat._id === "cash") {
        paymentStatsObj.cash = stat.count;
      } else if (stat._id === "gcash") {
        paymentStatsObj.gcash = stat.count;
      }
    });
    
    // Get inventory stats
    const inventoryItems = await InventoryItem.find();
    let lowStockItems = 0;
    let outOfStockItems = 0;
    let totalInventoryValue = 0;
    
    inventoryItems.forEach(item => {
      if (item.status === "low" || item.status === "critical") {
        lowStockItems++;
      }
      if (item.status === "out") {
        outOfStockItems++;
      }
      if (item.price && item.currentStock) {
        totalInventoryValue += item.currentStock * item.price;
      }
    });
    
    res.json({
      totalOrders,
      ordersToday,
      totalRevenue,
      paymentStats: paymentStatsObj,
      inventoryStats: {
        totalItems: inventoryItems.length,
        lowStockItems,
        outOfStockItems,
        totalInventoryValue: parseFloat(totalInventoryValue.toFixed(2))
      }
    });
  } catch (error) {
    console.error('Stats fetch error:', error);
    res.status(500).json({ 
      error: error.message 
    });
  }
});

// ==================== MENU MANAGEMENT ROUTES ====================

app.get("/api/menu", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { category, search, status } = req.query;
    let query = {};

    if (category && category !== 'all') {
      query.category = category;
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    if (search) {
      query.name = { $regex: search, $options: 'i' };
    }

    const items = await MenuItem.find(query).sort({ createdAt: -1 });
    res.json({ success: true, data: items });
  } catch (error) {
    console.error('Get menu items error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.get("/api/menu/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const item = await MenuItem.findById(req.params.id);
    
    if (!item) {
      return res.status(404).json({ 
        success: false, 
        message: 'Menu item not found' 
      });
    }

    res.json({ success: true, data: item });
  } catch (error) {
    console.error('Get menu item error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.post("/api/menu", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { name, price, category, image, stock, unit, vatable } = req.body;

    if (!name || !price || !category) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide name, price, and category' 
      });
    }

    const existingItem = await MenuItem.findOne({ 
      name: { $regex: new RegExp(`^${name}$`, 'i') } 
    });

    if (existingItem) {
      return res.status(400).json({ 
        success: false, 
        message: 'Menu item with this name already exists' 
      });
    }

    const newItem = new MenuItem({
      name,
      price: parseFloat(price),
      category,
      image: image || 'default_food.png',
      stock: stock || 100,
      unit: unit || 'pcs',
      vatable: vatable !== undefined ? vatable : true,
      status: 'available'
    });

    await newItem.save();

    res.status(201).json({ 
      success: true, 
      message: 'Menu item added successfully',
      data: newItem
    });
  } catch (error) {
    console.error('Add menu item error:', error);
    
    if (error.name === 'ValidationError') {
      return res.status(400).json({ 
        success: false, 
        message: error.message 
      });
    }
    
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.put("/api/menu/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { name, price, category, status, image, stock, unit, vatable } = req.body;

    const updatedItem = await MenuItem.findByIdAndUpdate(
      req.params.id,
      { 
        name, 
        price: parseFloat(price), 
        category,
        status,
        image,
        stock,
        unit,
        vatable,
        updatedAt: Date.now()
      },
      { new: true, runValidators: true }
    );

    if (!updatedItem) {
      return res.status(404).json({ 
        success: false, 
        message: 'Menu item not found' 
      });
    }

    res.json({ 
      success: true, 
      message: 'Menu item updated successfully',
      data: updatedItem
    });
  } catch (error) {
    console.error('Update menu item error:', error);
    
    if (error.name === 'ValidationError') {
      return res.status(400).json({ 
        success: false, 
        message: error.message 
      });
    }
    
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.delete("/api/menu/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const deletedItem = await MenuItem.findByIdAndDelete(req.params.id);

    if (!deletedItem) {
      return res.status(404).json({ 
        success: false, 
        message: 'Menu item not found' 
      });
    }

    res.json({ 
      success: true, 
      message: 'Menu item deleted successfully' 
    });
  } catch (error) {
    console.error('Delete menu item error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

app.get("/api/menu/categories/all", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const categories = [
      'Rice Bowl Meals',
      'Hot Sizzlers',
      'Party Tray',
      'Drinks',
      'Coffee',
      'Milk Tea',
      'Frappe',
      'Snacks & Appetizer',
      'Budget Meals Served with Rice',
      'Specialties'
    ];
    
    res.json({ success: true, data: categories });
  } catch (error) {
    console.error('Get categories error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// ==================== ADMIN DASHBOARD ROUTES ====================

app.get("/admindashboard", verifyToken, async (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");

  try {
    const totalProducts = await MenuItem.countDocuments();
    const totalOrders = await Order.countDocuments();
    const totalCustomers = await User.countDocuments({ role: "staff" });
    
    // Get total stock from MenuItem
    const menuItems = await MenuItem.find({}, "stock").lean();
    const totalStocks = menuItems.reduce((sum, p) => sum + (p.stock || 0), 0);

    res.render("admindashboard", { 
      user: req.user, 
      stats: { 
        totalProducts, 
        totalStocks, 
        totalOrders, 
        totalCustomers 
      } 
    });
  } catch (err) {
    console.error("ADMIN DASHBOARD ERROR:", err);
    res.render("admindashboard", { 
      user: req.user, 
      stats: { 
        totalProducts: 0, 
        totalStocks: 0, 
        totalOrders: 0, 
        totalCustomers: 0 
      } 
    });
  }
});

app.get("/admindashboard/dashboard", verifyToken, async (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");

  try {
    const totalOrders = await Order.countDocuments();
    const totalProducts = await MenuItem.countDocuments();
    const totalCustomers = await User.countDocuments({ role: "staff" });
    const totalRevenueResult = await Order.aggregate([
      { $group: { _id: null, total: { $sum: "$total" } } }
    ]);
    const totalRevenue = totalRevenueResult[0]?.total || 0;

    res.render("dashboard", { 
      stats: { 
        totalOrders, 
        totalProducts, 
        totalCustomers,
        totalRevenue 
      } 
    });
  } catch (err) {
    console.error("DASHBOARD ERROR:", err);
    res.render("dashboard", { 
      stats: { 
        totalOrders: 0, 
        totalProducts: 0, 
        totalCustomers: 0,
        totalRevenue: 0 
      } 
    });
  }
});

app.get("/admindashboard/inventory", verifyToken, (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");
  res.render("Inventory");
});

app.get("/admindashboard/addstaff", verifyToken, (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");
  res.render("addstaff");
});

app.get("/admindashboard/salesandreports", verifyToken, (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");
  res.render("salesandreports", {
    title: "Sales & Reports"
  });
});

app.get("/admindashboard/infosettings", verifyToken, (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");
  res.render("infosettings");
});

app.get("/admindashboard/orderhistory", verifyToken, (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");
  res.render("orderhistory");
});

app.get("/admindashboard/menumanagement", verifyToken, async (req, res) => {
  if (req.user.role !== "admin") return res.redirect("/staffdashboard");
  
  try {
    const menuItems = await MenuItem.find().sort({ createdAt: -1 }).limit(50);
    
    res.render("menumanagement", {
      user: req.user,
      initialMenuItems: menuItems
    });
  } catch (error) {
    console.error("Menu management load error:", error);
    res.render("menumanagement", {
      user: req.user,
      initialMenuItems: []
    });
  }
});

// ==================== STAFF DASHBOARD ====================

app.get("/staffdashboard", verifyToken, async (req, res, next) => {
  try {
    if (req.user.role !== "staff") return res.redirect("/admindashboard");

    // Get available menu items for staff dashboard
    const menuItems = await MenuItem.find({ status: 'available' }).lean();
    
    // Extract unique categories
    const categories = [...new Set(menuItems.map(p => p.category))].filter(Boolean);

    res.render("staffdashboard", {
      user: req.user,
      products: menuItems,
      categories
    });
  } catch (err) {
    console.error("STAFF DASHBOARD ERROR:", err);
    next(err);
  }
});

app.get("/logout", (req, res) => {
  res.clearCookie("token");
  res.redirect("/login");
});

// ==================== USER MANAGEMENT ROUTES ====================

app.get("/api/users", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const search = req.query.search || "";
    const query = search
      ? { username: { $regex: search, $options: "i" } }
      : {};

    const users = await User.find(query)
      .select("-password")
      .sort({ createdAt: -1 });

    res.json(users);
  } catch (error) {
    console.error("Users fetch error:", error);
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/users/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const user = await User.findById(req.params.id).select("-password");
    if (!user) return res.status(404).json({ message: "User not found" });

    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.put("/api/users/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const { username, password, role } = req.body;
    const updateData = { username, role };

    if (password && password.trim() !== "") {
      updateData.password = bcrypt.hashSync(password, 10);
    }

    if (username) {
      const existingUser = await User.findOne({
        username,
        _id: { $ne: req.params.id },
      });
      if (existingUser) {
        return res.status(400).json({ message: "Username already exists" });
      }
    }

    const user = await User.findByIdAndUpdate(req.params.id, updateData, {
      new: true,
    }).select("-password");

    if (!user) return res.status(404).json({ message: "User not found" });

    res.json({
      message: "User updated successfully",
      user,
    });
  } catch (error) {
    console.error("User update error:", error);
    res.status(400).json({ message: error.message });
  }
});

app.put("/api/users/:id/status", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const { status } = req.body;

    if (!["active", "inactive"].includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true }
    ).select("-password");

    if (!user) return res.status(404).json({ message: "User not found" });

    res.json({
      message: `User ${status === "active" ? "activated" : "deactivated"} successfully`,
      user,
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

app.delete("/api/users/:id", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    if (req.params.id === req.user.id) {
      return res.status(400).json({ message: "Cannot delete your own account" });
    }

    const user = await User.findByIdAndDelete(req.params.id);

    if (!user) return res.status(404).json({ message: "User not found" });

    res.json({ message: "User deleted successfully" });
  } catch (error) {
    console.error("User delete error:", error);
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/users/create", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const { username, password, role } = req.body;

    if (!username || !password) {
      return res
        .status(400)
        .json({ message: "Username and password are required" });
    }

    const existingUser = await User.findOne({ username });
    if (existingUser) {
      return res.status(409).json({ message: "Username already exists" });
    }

    const hashedPassword = bcrypt.hashSync(password, 10);

    const newUser = new User({
      username,
      password: hashedPassword,
      role: role || "staff",
      status: "active",
    });

    await newUser.save();

    const userData = newUser.toObject();
    delete userData.password;

    res.status(201).json({
      message: "User created successfully",
      user: userData,
    });
  } catch (error) {
    console.error("User creation error:", error);
    res.status(400).json({ message: error.message });
  }
});

app.get("/api/orders", verifyToken, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ error: "Access denied" });
    }

    const orders = await Order.find()
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    
    res.json(orders);
  } catch (error) {
    console.error("Orders fetch error:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== DATABASE INITIALIZATION ====================

async function initializeDatabase() {
  try {
    // Initialize default admin user
    const adminCount = await User.countDocuments({ role: "admin" });
    
    if (adminCount === 0) {
      const adminUser = new User({
        username: "admin",
        password: bcrypt.hashSync("admin123", 10),
        role: "admin",
        status: "active"
      });
      
      await adminUser.save();
      console.log("✅ Default admin user created: admin / admin123");
    }
    
    // Initialize default staff user
    const staffCount = await User.countDocuments({ role: "staff" });
    
    if (staffCount === 0) {
      const staffUser = new User({
        username: "staff",
        password: bcrypt.hashSync("staff123", 10),
        role: "staff",
        status: "active"
      });
      await staffUser.save();
      console.log("✅ Default staff user created: staff / staff123");
    }
    
    // ✅ FIXED: Initialize default menu items from your product catalog
    const menuItemCount = await MenuItem.countDocuments();
    
    if (menuItemCount === 0) {
      console.log("Initializing database with default menu items...");
      
      const defaultMenuItems = [
        { name: 'Korean Spicy Bulgogi (Pork)', price: 158, category: 'Rice Bowl Meals', image: 'korean_spicy_bulgogi.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Korean Salt and Pepper (Pork)', price: 158, category: 'Rice Bowl Meals', image: 'korean_salt_pepper_pork.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Crispy Pork Lechon Kawali', price: 158, category: 'Rice Bowl Meals', image: 'lechon_kawali.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Cream Dory Fish Fillet', price: 138, category: 'Rice Bowl Meals', image: 'cream_dory.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Buttered Honey Chicken', price: 128, category: 'Rice Bowl Meals', image: 'buttered_honey_chicken.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Buttered Spicy Chicken', price: 128, category: 'Rice Bowl Meals', image: 'buttered_spicy_chicken.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Chicken Adobo', price: 128, category: 'Rice Bowl Meals', image: 'chicken_adobo.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Pork Shanghai', price: 128, category: 'Rice Bowl Meals', image: 'pork_shanghai.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Sizzling Pork Sisig', price: 168, category: 'Hot Sizzlers', image: 'pork_sisig.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Sizzling Liempo', price: 168, category: 'Hot Sizzlers', image: 'liempo.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Sizzling Porkchop', price: 148, category: 'Hot Sizzlers', image: 'porkchop.png', stock: 100, unit: 'pcs', vatable: true },
        { name: 'Sizzling Fried Chicken', price: 148, category: 'Hot Sizzlers', image: 'fried_chicken.png', stock: 100, unit: 'pcs', vatable: true }
      ];
      
      for (const item of defaultMenuItems) {
        await MenuItem.findOneAndUpdate(
          { name: item.name },
          { $setOnInsert: item },
          { upsert: true, new: true }
        );
      }
      
      console.log(`✅ ${defaultMenuItems.length} default menu items created`);
    }
    
  } catch (error) {
    console.error("Error initializing database:", error);
  }
}   

await initializeDatabase();

// ==================== ERROR HANDLING ====================

app.use((req, res, next) => {
  res.status(404).send("Page not found");
});

app.use((err, req, res, next) => {
  console.error("GLOBAL ERROR:", err);
  res.status(500).json({ status: "error", message: err.message });
});

const PORT = process.env.PORT || 5050;
app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});