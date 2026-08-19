import { Module } from '@nestjs/common';
import { CustomRequestsController } from './custom-requests.controller';
import { CustomRequestsService } from './custom-requests.service';
import { RequestTransitionService } from './state-machine/request-transition.service';

@Module({
  controllers: [CustomRequestsController],
  providers: [CustomRequestsService, RequestTransitionService],
  exports: [CustomRequestsService],
})
export class CustomRequestsModule {}
