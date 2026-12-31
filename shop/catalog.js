(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ShopCatalog = factory();
})(typeof globalThis === 'object' ? globalThis : this, function () {
const products = [
  {id:1,name:'The Everyday Ceramic Mug',shop:'Clay & Kin Studio',price:32,category:'Home & Living',tag:'BESTSELLER',image:'photo-1514228742587-6b1558fcca3d'},
  {id:2,name:'Wildflower Meadow Print',shop:'Sunday Paper Co.',price:24,category:'Art & Prints',tag:'HANDMADE',image:'photo-1490750967868-88aa4486c946'},
  {id:3,name:'Organic Linen Market Tote',shop:'The Good Thread',price:38,category:'Accessories',tag:'MADE WITH CARE',image:'photo-1544816155-12df9643f363'},
  {id:4,name:'Dainty Gold Stacking Ring',shop:'Made by Marlow',price:48,category:'Jewelry',tag:'BESTSELLER',image:'photo-1605100804763-247f67b3557e'},
  {id:5,name:'Hand Poured Amber Candle',shop:'Slow Sunday Studio',price:28,category:'Home & Living',tag:'SMALL BATCH',image:'photo-1603006905003-be475563bc59'},
  {id:6,name:'A Little Thank You Gift Box',shop:'The Thoughtful Co.',price:45,category:'Gifts',tag:'GIFT READY',image:'photo-1549465220-1a8b9238cd48'},
  {id:7,name:'Botanical Art Print',shop:'Sunday Paper Co.',price:26,category:'Art & Prints',tag:'HANDMADE',image:'photo-1513519245088-0e12902e5a38'},
  {id:8,name:'Freshwater Pearl Earrings',shop:'Made by Marlow',price:42,category:'Jewelry',tag:'HANDMADE',image:'photo-1535632066927-ab7c9ab60908'}
];
return products;
});
