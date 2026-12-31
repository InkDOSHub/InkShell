process.on('exit',()=>console.error('MAXRSS',Math.round(process.resourceUsage().maxRSS/1024)))
