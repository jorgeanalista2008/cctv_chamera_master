import 'reflect-metadata';
import express from 'express';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './module';
async function main() {
  for (const key of ['JWT_SECRET','DASHBOARD_USER','DASHBOARD_PASSWORD','WORKER_ID','WORKER_TOKEN']) if (!process.env[key]) throw new Error(`Missing ${key}`);
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.use('/api/v1/telemetry/frames', express.raw({ type: 'image/jpeg', limit: '5mb' }));
  app.enableCors({origin: process.env.CORS_ORIGIN || 'http://localhost:3000'});
  app.useGlobalPipes(new ValidationPipe({whitelist:true, forbidNonWhitelisted:true, transform:true}));
  await app.listen(3001, '0.0.0.0');
}
void main();
