require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const db = require('./database');
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

let s3Client = null;
if (process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) {
  s3Client = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });
}

const app = express();
const PORT = process.env.PORT || 5000;
const db = new sqlite3.Database('./database.db');   // change filename if different

// Better initialization
db.serialize(() => {
    console.log("✅ Initializing database tables...");

    // Create all tables with IF NOT EXISTS
    db.run(`CREATE TABLE IF NOT EXISTS users (...)`);     // put your full users schema here
    db.run(`CREATE TABLE IF NOT EXISTS posts (...)`);
    // ... other tables

    console.log("✅ All tables initialized successfully");

    // Start the server ONLY after tables are ready
    app.listen(5000, () => {
        console.log("Server running on port 5000");
    });
});
// Middleware
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static('uploads'));

// Serve Admin Dashboard
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin-dashboard.html'));
});

// Create uploads directory if it doesn't exist
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads');
}

// Multer configuration for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({ 
  storage: storage,
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB limit
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif|webp/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);

    if (mimetype && extname) {
      return cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  }
});

// JWT Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid token' });
    }
    req.user = user;
    next();
  });
}

// Auth Routes
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }

  db.get('SELECT * FROM users WHERE username = ?', [username], (err, user) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }

    if (!user || !bcrypt.compareSync(password, user.password)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role
      }
    });
  });
});

app.get('/api/auth/me', authenticateToken, (req, res) => {
  db.get('SELECT id, username, email, role FROM users WHERE id = ?', [req.user.id], (err, user) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(user);
  });
});

// Posts Routes
app.get('/api/posts', (req, res) => {
  const query = `
    SELECT p.*, u.username as author 
    FROM posts p 
    LEFT JOIN users u ON p.author_id = u.id 
    ORDER BY p.created_at DESC
  `;
  
  db.all(query, (err, posts) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(posts);
  });
});

app.get('/api/posts/:id', (req, res) => {
  const { id } = req.params;
  const query = `
    SELECT p.*, u.username as author 
    FROM posts p 
    LEFT JOIN users u ON p.author_id = u.id 
    WHERE p.id = ?
  `;
  
  db.get(query, [id], (err, post) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }
    res.json(post);
  });
});

app.post('/api/posts', authenticateToken, (req, res) => {
  const { title, content, excerpt, status, thumbnail } = req.body;
  const slug = title.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-');

  db.run(
    'INSERT INTO posts (title, slug, content, excerpt, status, author_id, thumbnail) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [title, slug, content, excerpt, status || 'draft', req.user.id, thumbnail],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      res.json({ id: this.lastID, message: 'Post created successfully' });
    }
  );
});

app.put('/api/posts/:id', authenticateToken, (req, res) => {
  const { title, content, excerpt, status, thumbnail } = req.body;
  const { id } = req.params;

  db.run(
    'UPDATE posts SET title = ?, content = ?, excerpt = ?, status = ?, thumbnail = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [title, content, excerpt, status, thumbnail, id],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Post not found' });
      }
      res.json({ message: 'Post updated successfully' });
    }
  );
});

app.delete('/api/posts/:id', authenticateToken, (req, res) => {
  const { id } = req.params;

  db.run('DELETE FROM posts WHERE id = ?', [id], function(err) {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    if (this.changes === 0) {
      return res.status(404).json({ error: 'Post not found' });
    }
    res.json({ message: 'Post deleted successfully' });
  });
});

// Pages Routes
app.get('/api/pages', authenticateToken, (req, res) => {
  db.all('SELECT * FROM pages ORDER BY created_at DESC', (err, pages) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(pages);
  });
});

app.post('/api/pages', authenticateToken, (req, res) => {
  const { title, content, status, template } = req.body;
  const slug = title.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-');

  db.run(
    'INSERT INTO pages (title, slug, content, status, template) VALUES (?, ?, ?, ?, ?)',
    [title, slug, content, status || 'draft', template || 'default'],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      res.json({ id: this.lastID, message: 'Page created successfully' });
    }
  );
});

app.put('/api/pages/:id', authenticateToken, (req, res) => {
  const { title, content, status, template } = req.body;
  const { id } = req.params;

  db.run(
    'UPDATE pages SET title = ?, content = ?, status = ?, template = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [title, content, status, template, id],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Page not found' });
      }
      res.json({ message: 'Page updated successfully' });
    }
  );
});

app.delete('/api/pages/:id', authenticateToken, (req, res) => {
  const { id } = req.params;

  db.run('DELETE FROM pages WHERE id = ?', [id], function(err) {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    if (this.changes === 0) {
      return res.status(404).json({ error: 'Page not found' });
    }
    res.json({ message: 'Page deleted successfully' });
  });
});

// Menu Routes
app.get('/api/menus', authenticateToken, (req, res) => {
  db.all('SELECT * FROM menus ORDER BY created_at', (err, menus) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(menus);
  });
});

app.post('/api/menus', authenticateToken, (req, res) => {
  const { name, location, description } = req.body;

  db.run(
    'INSERT INTO menus (name, location, description) VALUES (?, ?, ?)',
    [name, location, description],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      res.json({ id: this.lastID, message: 'Menu created successfully' });
    }
  );
});

app.get('/api/menu-items/:menuId', authenticateToken, (req, res) => {
  const { menuId } = req.params;
  
  const query = `
    SELECT mi.*, parent.title as parent_title 
    FROM menu_items mi 
    LEFT JOIN menu_items parent ON mi.parent_id = parent.id 
    WHERE mi.menu_id = ? 
    ORDER BY mi.order_index
  `;
  
  db.all(query, [menuId], (err, items) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(items);
  });
});

app.post('/api/menu-items', authenticateToken, (req, res) => {
  const { menu_id, parent_id, title, url, target, order_index } = req.body;

  db.run(
    'INSERT INTO menu_items (menu_id, parent_id, title, url, target, order_index) VALUES (?, ?, ?, ?, ?, ?)',
    [menu_id, parent_id, title, url, target || '_self', order_index || 0],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      res.json({ id: this.lastID, message: 'Menu item created successfully' });
    }
  );
});

app.put('/api/menu-items/:id', authenticateToken, (req, res) => {
  const { id } = req.params;
  const { parent_id, title, url, target, order_index } = req.body;

  db.run(
    'UPDATE menu_items SET parent_id = ?, title = ?, url = ?, target = ?, order_index = ? WHERE id = ?',
    [parent_id, title, url, target, order_index, id],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Menu item not found' });
      }
      res.json({ message: 'Menu item updated successfully' });
    }
  );
});

app.delete('/api/menu-items/:id', authenticateToken, (req, res) => {
  const { id } = req.params;

  db.run('DELETE FROM menu_items WHERE id = ?', [id], function(err) {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    if (this.changes === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }
    res.json({ message: 'Menu item deleted successfully' });
  });
});

// Theme Settings Routes
app.get('/api/theme-settings', authenticateToken, (req, res) => {
  db.all('SELECT * FROM theme_settings ORDER BY key', (err, settings) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(settings);
  });
});

app.put('/api/theme-settings', authenticateToken, (req, res) => {
  const settings = req.body;
  
  const updatePromises = Object.entries(settings).map(([key, value]) => {
    return new Promise((resolve, reject) => {
      db.run(
        'UPDATE theme_settings SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ?',
        [value, key],
        function(err) {
          if (err) reject(err);
          else resolve(this.changes);
        }
      );
    });
  });

  Promise.all(updatePromises)
    .then(() => res.json({ message: 'Theme settings updated successfully' }))
    .catch(err => res.status(500).json({ error: 'Database error' }));
});

// Theme Layouts Routes
app.get('/api/theme-layouts', authenticateToken, (req, res) => {
  db.all('SELECT * FROM theme_layouts ORDER BY created_at', (err, layouts) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(layouts);
  });
});

app.post('/api/theme-layouts', authenticateToken, (req, res) => {
  const { name, content } = req.body;

  // Set all other layouts to inactive
  db.run('UPDATE theme_layouts SET is_active = 0', (err) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }

    // Insert new layout as active
    db.run(
      'INSERT INTO theme_layouts (name, content, is_active) VALUES (?, ?, 1)',
      [name, content],
      function(err) {
        if (err) {
          return res.status(500).json({ error: 'Database error' });
        }
        res.json({ id: this.lastID, message: 'Theme layout created successfully' });
      }
    );
  });
});

app.put('/api/theme-layouts/:id', authenticateToken, (req, res) => {
  const { id } = req.params;
  const { name, content, is_active } = req.body;

  if (is_active) {
    // Set all layouts to inactive first
    db.run('UPDATE theme_layouts SET is_active = 0', (err) => {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }

      // Update the selected layout as active
      db.run(
        'UPDATE theme_layouts SET name = ?, content = ?, is_active = 1 WHERE id = ?',
        [name, content, id],
        function(err) {
          if (err) {
            return res.status(500).json({ error: 'Database error' });
          }
          if (this.changes === 0) {
            return res.status(404).json({ error: 'Layout not found' });
          }
          res.json({ message: 'Theme layout updated successfully' });
        }
      );
    });
  } else {
    db.run(
      'UPDATE theme_layouts SET name = ?, content = ?, is_active = 0 WHERE id = ?',
      [name, content, id],
      function(err) {
        if (err) {
          return res.status(500).json({ error: 'Database error' });
        }
        if (this.changes === 0) {
          return res.status(404).json({ error: 'Layout not found' });
        }
        res.json({ message: 'Theme layout updated successfully' });
      }
    );
  }
});

// Media Routes
app.get('/api/media', authenticateToken, (req, res) => {
  db.all('SELECT * FROM media ORDER BY created_at DESC', (err, media) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(media);
  });
});

app.post('/api/media', authenticateToken, upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  let finalUrl = `/uploads/${req.file.filename}`;
  let finalPath = req.file.path;

  try {
    // If R2 is configured, upload to Cloudflare
    if (s3Client && process.env.R2_BUCKET_NAME) {
      const fileStream = fs.createReadStream(req.file.path);
      const uploadParams = {
        Bucket: process.env.R2_BUCKET_NAME,
        Key: `uploads/${req.file.filename}`,
        Body: fileStream,
        ContentType: req.file.mimetype,
      };
      
      await s3Client.send(new PutObjectCommand(uploadParams));
      
      const r2PublicUrl = process.env.R2_PUBLIC_URL ? process.env.R2_PUBLIC_URL.replace(/\/$/, '') : '';
      if (r2PublicUrl) {
        finalUrl = `${r2PublicUrl}/uploads/${req.file.filename}`;
      }
      
      // Optionally remove local file to save disk space
      try {
        fs.unlinkSync(req.file.path);
      } catch (e) {
        console.error("Failed to clean up local file:", e);
      }
    }
  } catch (uploadError) {
    console.error('Error uploading to R2:', uploadError);
    return res.status(500).json({ error: 'Failed to upload image to cloud storage' });
  }

  db.run(
    'INSERT INTO media (filename, original_name, mime_type, size, path) VALUES (?, ?, ?, ?, ?)',
    [req.file.filename, req.file.originalname, req.file.mimetype, req.file.size, finalPath],
    function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      res.json({
        id: this.lastID,
        filename: req.file.filename,
        original_name: req.file.originalname,
        mime_type: req.file.mimetype,
        size: req.file.size,
        path: finalPath,
        url: finalUrl
      });
    }
  );
});

app.delete('/api/media/:id', authenticateToken, (req, res) => {
  const { id } = req.params;

  // Get file info before deleting
  db.get('SELECT * FROM media WHERE id = ?', [id], (err, media) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }

    if (!media) {
      return res.status(404).json({ error: 'Media not found' });
    }

    // Delete file from filesystem
    if (fs.existsSync(media.path)) {
      fs.unlinkSync(media.path);
    }

    // Delete from database
    db.run('DELETE FROM media WHERE id = ?', [id], function(err) {
      if (err) {
        return res.status(500).json({ error: 'Database error' });
      }
      res.json({ message: 'Media deleted successfully' });
    });
  });
});

// User Management Routes
app.get('/api/users', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }

  db.all('SELECT id, username, email, role, created_at FROM users ORDER BY created_at', (err, users) => {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(users);
  });
});

app.post('/api/users', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }

  const { username, email, password, role } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ error: 'Username, email, and password required' });
  }

  const hashedPassword = bcrypt.hashSync(password, 10);

  db.run(
    'INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, ?)',
    [username, email, hashedPassword, role || 'user'],
    function(err) {
      if (err) {
        if (err.code === 'SQLITE_CONSTRAINT') {
          return res.status(400).json({ error: 'Username or email already exists' });
        }
        return res.status(500).json({ error: 'Database error' });
      }
      res.json({ id: this.lastID, message: 'User created successfully' });
    }
  );
});

app.put('/api/users/:id', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }

  const { id } = req.params;
  const { username, email, role, password } = req.body;

  let query, params;
  if (password) {
    const hashedPassword = bcrypt.hashSync(password, 10);
    query = 'UPDATE users SET username = ?, email = ?, role = ?, password = ? WHERE id = ?';
    params = [username, email, role, hashedPassword, id];
  } else {
    query = 'UPDATE users SET username = ?, email = ?, role = ? WHERE id = ?';
    params = [username, email, role, id];
  }

  db.run(query, params, function(err) {
    if (err) {
      if (err.code === 'SQLITE_CONSTRAINT') {
        return res.status(400).json({ error: 'Username or email already exists' });
      }
      return res.status(500).json({ error: 'Database error' });
    }
    if (this.changes === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json({ message: 'User updated successfully' });
  });
});

app.delete('/api/users/:id', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }

  const { id } = req.params;

  if (id == req.user.id) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }

  db.run('DELETE FROM users WHERE id = ?', [id], function(err) {
    if (err) {
      return res.status(500).json({ error: 'Database error' });
    }
    if (this.changes === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json({ message: 'User deleted successfully' });
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
