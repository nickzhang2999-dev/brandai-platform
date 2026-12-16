'use strict';
const path = require('node:path');
const { yauzl } = require(path.resolve(__dirname,'../node_modules/playwright-core/lib/utilsBundle.js'));

// Decode the application's store-only ZIP independently. No extraction to disk.
exports.readVariantZip = file => new Promise((resolve,reject) => {
  yauzl.open(file,{lazyEntries:true},(error,zip) => {
    if(error)return reject(error);
    const content = new Map();
    let bytes = 0;
    const fail = err => { zip.close(); reject(err); };
    zip.on('error',reject).on('end',()=>resolve(content));
    zip.on('entry',entry=>{
      bytes += entry.uncompressedSize;
      if(bytes>64*1024*1024 || entry.compressionMethod!==0 || content.has(entry.fileName))
        return fail(Error('Unexpected entry in variant archive'));
      zip.openReadStream(entry, (err,stream) => {
        if(err)return fail(err);
        const parts=[];
        stream.on('error',fail).on('data',part=>parts.push(part)).on('end',()=>{
          content.set(entry.fileName,Buffer.concat(parts));zip.readEntry();
        });
      });
    });
    zip.readEntry();
  });
});
