'use strict';
const {catalog} = require('../../agent/service.cjs');
exports.handler = async event => {
  const headers = {'Content-Type':'application/json; charset=utf-8', 'X-Content-Type-Options':'nosniff',
    'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Methods':'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type, Poppy-Version, Poppy-Session', 'Cache-Control':'no-store'};
  if (event.httpMethod==='OPTIONS') return {statusCode:204,headers,body:''};
  if (!['GET','HEAD'].includes(event.httpMethod)) return {statusCode:405,headers:{...headers,Allow:'GET, HEAD, OPTIONS'},body:''};
  if (Object.keys(event.queryStringParameters || {}).length) return {statusCode:400,headers,body:''};
  headers['Cache-Control']='public, max-age=300';
  return {statusCode:200,headers,body:event.httpMethod==='HEAD'?'':JSON.stringify(catalog())};
};
