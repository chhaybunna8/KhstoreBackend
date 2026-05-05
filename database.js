const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.join(__dirname, 'database.db');

const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error opening database:', err.message);
  } else {
    console.log('Connected to SQLite database');
    initializeTables();
  }
});

function initializeTables() {
  // Users table
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT DEFAULT 'user',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Posts table
  db.run(`
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      thumbnail TEXT,
      content TEXT,
      excerpt TEXT,
      status TEXT DEFAULT 'draft',
      author_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (author_id) REFERENCES users (id)
    )
  `);

  // Migrate existing posts table to add thumbnail if it doesn't exist
  db.run("ALTER TABLE posts ADD COLUMN thumbnail TEXT", (err) => {
    // Error is expected if column already exists, so we ignore it
  });

  // Pages table
  db.run(`
    CREATE TABLE IF NOT EXISTS pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      content TEXT,
      status TEXT DEFAULT 'draft',
      template TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Menus table
  db.run(`
    CREATE TABLE IF NOT EXISTS menus (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      description TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Menu items table
  db.run(`
    CREATE TABLE IF NOT EXISTS menu_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      menu_id INTEGER NOT NULL,
      parent_id INTEGER,
      title TEXT NOT NULL,
      url TEXT,
      order_index INTEGER DEFAULT 0,
      target TEXT DEFAULT '_self',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (menu_id) REFERENCES menus (id) ON DELETE CASCADE,
      FOREIGN KEY (parent_id) REFERENCES menu_items (id) ON DELETE CASCADE
    )
  `);

  // Theme settings table
  db.run(`
    CREATE TABLE IF NOT EXISTS theme_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT UNIQUE NOT NULL,
      value TEXT,
      type TEXT DEFAULT 'text',
      description TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Theme layouts table
  db.run(`
    CREATE TABLE IF NOT EXISTS theme_layouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      content TEXT,
      is_active BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Media table
  db.run(`
    CREATE TABLE IF NOT EXISTS media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT,
      size INTEGER,
      path TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Create default admin user
  const bcrypt = require('bcryptjs');
  const hashedPassword = bcrypt.hashSync('admin123', 10);
  
  db.run(`
    INSERT OR IGNORE INTO users (username, email, password, role) 
    VALUES ('admin', 'admin@webstore.com', ?, 'admin')
  `, [hashedPassword]);

  // Create default theme settings
  const defaultSettings = [
    ['site_title', 'WebStore', 'text', 'Website title'],
    ['site_description', 'Your trusted online store', 'textarea', 'Website description'],
    ['primary_color', '#2563eb', 'color', 'Primary theme color'],
    ['secondary_color', '#64748b', 'color', 'Secondary theme color'],
    ['header_logo', '', 'image', 'Header logo'],
    ['footer_logo', '', 'image', 'Footer logo'],
    ['contact_email', 'info@webstore.com', 'email', 'Contact email'],
    ['contact_phone', '(555) 123-4567', 'text', 'Contact phone'],
    ['contact_address', '123 Store Street, City, State 12345', 'text', 'Contact address']
  ];

  defaultSettings.forEach(([key, value, type, description]) => {
    db.run(`
      INSERT OR IGNORE INTO theme_settings (key, value, type, description) 
      VALUES (?, ?, ?, ?)
    `, [key, value, type, description]);
  });

  // Create default menu
  db.run(`
    INSERT OR IGNORE INTO menus (name, location, description) 
    VALUES ('Main Menu', 'header', 'Main navigation menu')
  `, function(err) {
    if (!err) {
      const menuId = this.lastID;
      
      // Create default menu items
      const defaultMenuItems = [
        [menuId, null, 'Home', '/', 1],
        [menuId, null, 'Products', '/products', 2],
        [menuId, null, 'About', '/about', 3],
        [menuId, null, 'Contact', '/contact', 4]
      ];

      defaultMenuItems.forEach(([menuId, parentId, title, url, order]) => {
        db.run(`
          INSERT OR IGNORE INTO menu_items (menu_id, parent_id, title, url, order_index) 
          VALUES (?, ?, ?, ?, ?)
        `, [menuId, parentId, title, url, order]);
      });
    }
  });

  console.log('Database tables initialized successfully');
}

module.exports = db;
