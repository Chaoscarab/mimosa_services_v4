// NOTE: This is a socket event handler meant to be called in the context of a worker or workerManager
// where 'this' has addTask() and logger properties, and socket is the worker's socket connection
async function getLinkedinSearchId (data, socket, io, context){
    //limit is the number of results to return
    const { uuid, mediaAccountId, workspaceId, userId, parameterType, keyword, limit } = data;

    try{
        //verify if the user has access to the media account which means check if the media account belongs to the workspace and the user has access to the workspace   
    const hasAccess = true //await verifyWorkspaceAccess(userId, workspaceId, mediaAccountId);
    if (!hasAccess) {
      socket.emit(`user_${userId}`, {
        uuid,
        status: 'error',
        message: 'Access denied'
      });
      return;
    }

    io.emit(`user_${userId}`, {
      uuid,
      status: 'connecting'
    });

    const taskData = {
              parameterType,
              keyword,
              limit: limit || 20,
              mediaAccountId,
              userId
            };
    await context.addTask(
      uuid, 
      'linkedin_search_id',
      workspaceId,
      taskData
                    );

    socket.to(`user_${userId}`).emit('search_linkedin_id_response', {
          uuid,
          status: 'searching'
        });

    } catch (error) {
    context.logger.error('Search error:', error);
    socket.emit(`user_${userId}`, {
      uuid,
      status: 'error',
      message: error.message
    });
  }
}

module.exports = {
    getLinkedinSearchId
};